-- Record when each keg's baseline reading was taken, so the app can hold the level at the
-- racked / set amount until then. "If the user says there's 10 L, there's 10 L."
alter table public.kegs add column if not exists baseline_at timestamptz;

-- Backfill: the calm reading the baseline came from (first one at or after the zero whose tilt
-- matches), otherwise the zero time itself (keg_set_level takes its baseline at once).
update public.kegs k
set baseline_at = coalesce(
  (select kr.recorded_at
     from public.keg_readings kr
     join public.keg_sensors s on s.device = kr.device and s.slot = k.slot
    where kr.recorded_at >= k.zero_at
      and abs(public.keg_tilt(kr, s) - k.baseline_tilt) < 0.0005
    order by kr.recorded_at
    limit 1),
  k.zero_at)
where k.baseline_tilt is not null and k.baseline_at is null;

-- The trigger stamps the time with the baseline
create or replace function public.keg_take_baseline()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare s public.keg_sensors;
begin
  select * into s from public.keg_sensors where device = new.device;
  if found and public.keg_calm(new, s) then
    update public.kegs k
      set baseline_tilt = public.keg_tilt(new, s), baseline_cross = public.keg_cross(new, s),
          baseline_at = new.recorded_at
    where k.slot = s.slot and k.emptied_at is null and k.baseline_tilt is null
      and new.recorded_at >= k.zero_at + interval '5 minutes';
  end if;
  return new;
end $function$;

-- keg_set_level: same body, plus baseline_at
create or replace function public.keg_set_level(p_keg_id bigint, p_litres numeric, p_recalibrate boolean default false)
returns jsonb
language plpgsql
set search_path to 'public'
as $function$
declare
  k public.kegs; s public.keg_sensors; r public.keg_readings;
  tilt numeric; cross_now numeric; new_dpl numeric;
begin
  select * into k from public.kegs where id = p_keg_id and emptied_at is null;
  if not found then raise exception 'Keg not found or already finished'; end if;
  select * into s from public.keg_sensors where slot = k.slot;
  if found then
    select kr.* into r from public.keg_readings kr where kr.device = s.device
      and kr.recorded_at > now() - interval '15 minutes' and public.keg_calm(kr, s)
      order by kr.recorded_at desc limit 1;
    tilt := public.keg_tilt(r, s);
    cross_now := public.keg_cross(r, s);
  end if;
  if p_recalibrate then
    if tilt is null or k.baseline_tilt is null then
      raise exception 'Need a recent calm reading and an existing zero to recalibrate';
    end if;
    if abs(p_litres - k.start_litres) < 3 then
      raise exception 'Recalibrating needs at least 3 L difference from the last level (% L)', round(k.start_litres, 1);
    end if;
    new_dpl := (tilt - k.baseline_tilt) / (p_litres - k.start_litres);
    if new_dpl = 0 then raise exception 'The angle has not changed, so the sensitivity cannot be worked out'; end if;
    update public.keg_sensors set deg_per_litre = round(new_dpl, 5) where device = s.device;
  end if;
  update public.kegs
    set start_litres = p_litres, zero_at = now(), baseline_tilt = tilt, baseline_cross = cross_now,
        baseline_at = case when tilt is null then null else now() end, checked_at = null
  where id = k.id;
  return jsonb_build_object('baseline', tilt, 'deg_per_litre', coalesce(round(new_dpl, 5), s.deg_per_litre));
end $function$;

-- Expose baseline_at on keg_status (added on the end so the view can be replaced in place)
do $$
declare d text := pg_get_viewdef('public.keg_status'::regclass, true);
begin
  if position('AS baseline_at' in d) = 0 then
    d := replace(d, ' AS colour' || E'\n' || '   FROM base b',
                    ' AS colour,' || E'\n' || '    (b.k).baseline_at AS baseline_at' || E'\n' || '   FROM base b');
    if position('AS baseline_at' in d) = 0 then
      raise exception 'keg_status definition not in the expected shape';
    end if;
    execute 'create or replace view public.keg_status with (security_invoker = true) as ' || d;
  end if;
end $$;

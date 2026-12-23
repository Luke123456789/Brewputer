-- Manual hold: an override with expires_at in year 9000+ ("Until I change it") sets the target but
-- keeps the batch's normal reply (name, OG, corrected gravity, day). Timed test mode is unchanged.
create or replace function public.log_reading(r jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  rec public.readings;
  b public.batches;
  ov public.controller_override;
  hold boolean := false;
  tol_set numeric;
  dh text;
begin
  -- velocity: the Pill sometimes sends garbage (e.g. -13249.6 points/day) that overflows
  -- the numeric(6,2) column and rejects the whole reading. Anything over 1000 points/day is dropped.
  -- chamber: anything other than cooling/heating/idle is stored as null rather than rejecting the reading.
  insert into public.readings (device, gravity, beer_temp, probe_temp, pill_battery, velocity, pill_angle, pill_rssi, wifi_rssi, free_heap, chamber)
  values (
    coalesce(r ->> 'device', 'fermentation-controller'),
    (r ->> 'gravity')::numeric, (r ->> 'beer_temp')::numeric, (r ->> 'probe_temp')::numeric,
    (r ->> 'pill_battery')::numeric,
    case when abs((r ->> 'velocity')::numeric) < 1000 then (r ->> 'velocity')::numeric end,
    (r ->> 'pill_angle')::numeric,
    (r ->> 'pill_rssi')::numeric, (r ->> 'wifi_rssi')::numeric, (r ->> 'free_heap')::numeric,
    case when lower(r ->> 'chamber') in ('cooling', 'heating', 'idle') then lower(r ->> 'chamber') end
  ) returning * into rec;

  select tolerance into tol_set from public.controller_settings where device = rec.device;

  select * into ov from public.controller_override
   where device = rec.device and expires_at > now();
  if found then
    update public.readings set target_temp = ov.setpoint where id = rec.id;
    hold := ov.expires_at >= '9000-01-01'::timestamptz;
    if not hold then
      return jsonb_build_object('n', 'TEST MODE', 't', ov.setpoint, 'tol', coalesce(tol_set, 0.5), 'm', 1);
    end if;
    rec.target_temp := ov.setpoint;
    tol_set := coalesce(tol_set, 0.5);
  end if;

  if rec.batch_id is null then
    return jsonb_strip_nulls(jsonb_build_object('n', 'No batch', 't', case when hold then ov.setpoint end, 'tol', tol_set));
  end if;

  select * into b from public.batches where id = rec.batch_id;

  -- dh: a dry hop that is due and not yet added (or due to come out), for the CYD to flag
  select left(case when e ->> 'done_at' is null then 'Add ' else 'Remove ' end || (e ->> 'what'), 24) into dh
    from jsonb_array_elements(coalesce(b.dry_hops, '[]'::jsonb)) e
   where (e ->> 'due_at' is not null and e ->> 'done_at' is null)
      or (e ->> 'remove_due_at' is not null and e ->> 'removed_at' is null)
   limit 1;

  return jsonb_strip_nulls(jsonb_build_object(
    'n', b.name,
    'og', public.effective_og(b.id),
    'g', case when rec.gravity_raw is not null then rec.gravity end,
    'd', floor(extract(epoch from (now() - b.started_at)) / 86400)::int + 1,
    't', rec.target_temp,
    'tol', coalesce(tol_set, b.temp_tolerance),
    's', case when b.profile is not null then rec.step_index + 1 end,
    'ns', case when b.profile is not null then jsonb_array_length(b.profile) end,
    'dh', dh
  ));
end $function$;

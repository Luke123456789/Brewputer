-- Saved fermentation profiles, dry hop schedules and phone reminders (applied via Supabase MCP 2026-12-17).
--
-- * fermentation_profiles: a library of reusable profiles (steps + dry hops + tolerance).
-- * batches.profile_id / batches.dry_hops: a batch keeps its own copy, so editing a saved
--   profile never changes a running batch.
-- * A dry hop item: { id, what, when: 'day' | 'step' | 'gravity', value, remove_after_days?,
--   due_at?, done_at?, remove_due_at?, removed_at? }
--     day     -> due `value` days after the batch started
--     step    -> due when profile step `value` (1-based) starts
--     gravity -> due once the last two readings are at or below SG `value`
-- * check_dry_hops() runs every 10 minutes (pg_cron), stamps due_at / remove_due_at and pushes
--   a notification through ntfy.sh (pg_net) if a topic is set in notify_settings.
-- * log_reading() returns 'dh' (what to add) to the CYD while a dry hop is due and not done.

create extension if not exists pg_net;
create extension if not exists pg_cron;

create or replace function public.valid_dry_hops(d jsonb) returns boolean
language sql immutable set search_path = public as $$
  select d is null or (jsonb_typeof(d) = 'array' and not exists (
    select 1 from jsonb_array_elements(d) e
    where not (
      jsonb_typeof(e) = 'object'
      and jsonb_typeof(e -> 'what') = 'string' and length(e ->> 'what') between 1 and 80
      and (e ->> 'when') in ('day', 'step', 'gravity')
      and jsonb_typeof(e -> 'value') = 'number'
      and coalesce(jsonb_typeof(e -> 'remove_after_days'), 'null') in ('number', 'null')
    )))
$$;

create table if not exists public.fermentation_profiles (
  id bigint generated always as identity primary key,
  name text not null check (length(trim(name)) between 1 and 60),
  notes text check (notes is null or length(notes) <= 2000),
  steps jsonb not null check (jsonb_typeof(steps) = 'array' and jsonb_array_length(steps) > 0),
  dry_hops jsonb not null default '[]'::jsonb check (public.valid_dry_hops(dry_hops)),
  temp_tolerance numeric not null default 1 check (temp_tolerance between 0.2 and 5),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.fermentation_profiles enable row level security;
drop policy if exists "owners manage profiles" on public.fermentation_profiles;
create policy "owners manage profiles" on public.fermentation_profiles
  for all to authenticated using ((select public.is_owner())) with check ((select public.is_owner()));

create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = public as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists fermentation_profiles_touch on public.fermentation_profiles;
create trigger fermentation_profiles_touch before update on public.fermentation_profiles
  for each row execute function public.touch_updated_at();

alter table public.batches
  add column if not exists profile_id bigint references public.fermentation_profiles(id) on delete set null,
  add column if not exists dry_hops jsonb;
alter table public.batches drop constraint if exists batches_dry_hops_valid;
alter table public.batches add constraint batches_dry_hops_valid check (public.valid_dry_hops(dry_hops));

-- ---------- Notifications (ntfy.sh) ----------

create table if not exists public.notify_settings (
  id smallint primary key default 1 check (id = 1),
  ntfy_topic text check (ntfy_topic is null or ntfy_topic ~ '^[A-Za-z0-9_-]{12,64}$'),
  app_url text check (app_url is null or app_url ~ '^https://'),
  updated_at timestamptz not null default now()
);
alter table public.notify_settings enable row level security;
drop policy if exists "owners manage notify settings" on public.notify_settings;
create policy "owners manage notify settings" on public.notify_settings
  for all to authenticated using ((select public.is_owner())) with check ((select public.is_owner()));

create or replace function public.send_notification(p_title text, p_message text, p_tags text[] default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare s public.notify_settings;
begin
  select * into s from public.notify_settings where id = 1;
  if s.ntfy_topic is null then return null; end if;
  return net.http_post(
    url := 'https://ntfy.sh',
    body := jsonb_strip_nulls(jsonb_build_object(
      'topic', s.ntfy_topic, 'title', p_title, 'message', p_message,
      'tags', to_jsonb(p_tags), 'priority', 4, 'click', s.app_url)),
    headers := '{"Content-Type": "application/json"}'::jsonb);
end $$;
revoke all on function public.send_notification(text, text, text[]) from public, anon, authenticated;

-- "Send a test" button in the app
create or replace function public.notify_test() returns bigint
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'Not allowed'; end if;
  return public.send_notification('Brewputer', 'Test notification: dry hop reminders will arrive like this.', array['beer']);
end $$;
revoke all on function public.notify_test() from public, anon;
grant execute on function public.notify_test() to authenticated;

-- ---------- Dry hop reminders ----------

create or replace function public.dry_hop_is_due(b public.batches, item jsonb) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare v numeric := (item ->> 'value')::numeric; n int; g numeric;
begin
  case item ->> 'when'
    when 'day' then
      return now() >= b.started_at + make_interval(secs => (v * 86400)::double precision);
    when 'step' then
      return b.profile is not null and b.step_index + 1 >= v;
    when 'gravity' then
      select count(*), max(gravity) into n, g from (
        select gravity from public.readings
        where batch_id = b.id and gravity is not null and recorded_at > now() - interval '3 hours'
        order by recorded_at desc limit 2) x;
      return n = 2 and g <= v;
    else return false;
  end case;
exception when others then return false;
end $$;

create or replace function public.check_dry_hops() returns int
language plpgsql security definer set search_path = public as $$
declare
  b public.batches;
  item jsonb;
  items jsonb;
  changed boolean;
  sent int := 0;
  rem numeric;
begin
  for b in select * from public.batches
           where ended_at is null and dry_hops is not null and jsonb_array_length(dry_hops) > 0
           for update
  loop
    items := '[]'::jsonb;
    changed := false;
    for item in select value from jsonb_array_elements(b.dry_hops) loop
      rem := (item ->> 'remove_after_days')::numeric;
      if item ->> 'due_at' is null and item ->> 'done_at' is null and public.dry_hop_is_due(b, item) then
        item := item || jsonb_build_object('due_at', now());
        perform public.send_notification('Dry hop time: ' || b.name, 'Add ' || (item ->> 'what') || '.', array['hop', 'beer']);
        changed := true; sent := sent + 1;
      elsif item ->> 'done_at' is not null and item ->> 'remove_due_at' is null and item ->> 'removed_at' is null
            and rem is not null
            and now() >= (item ->> 'done_at')::timestamptz + make_interval(secs => (rem * 86400)::double precision) then
        item := item || jsonb_build_object('remove_due_at', now());
        perform public.send_notification('Dry hops done: ' || b.name,
          (item ->> 'what') || ' has had ' || rem || ' days. Take the hops out or cold crash.', array['hop']);
        changed := true; sent := sent + 1;
      end if;
      items := items || jsonb_build_array(item);
    end loop;
    if changed then update public.batches set dry_hops = items where id = b.id; end if;
  end loop;
  return sent;
end $$;
revoke all on function public.check_dry_hops() from public, anon, authenticated;

-- Mark a dry hop as added ('done_at') or taken out ('removed_at'); p_undo clears it again.
create or replace function public.dry_hop_mark(p_batch_id bigint, p_item_id text, p_field text, p_undo boolean default false)
returns jsonb language plpgsql set search_path = public as $$
declare d jsonb;
begin
  if p_field not in ('done_at', 'removed_at') then raise exception 'Unknown field %', p_field; end if;
  update public.batches
     set dry_hops = (
       select jsonb_agg(case when e ->> 'id' = p_item_id
                             then case when p_undo then e - p_field else e || jsonb_build_object(p_field, now()) end
                             else e end order by o)
       from jsonb_array_elements(dry_hops) with ordinality as t(e, o))
   where id = p_batch_id and dry_hops is not null
  returning dry_hops into d;
  if not found then raise exception 'Batch not found'; end if;
  return d;
end $$;
revoke all on function public.dry_hop_mark(bigint, text, text, boolean) from public, anon;
grant execute on function public.dry_hop_mark(bigint, text, text, boolean) to authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'dry-hop-reminders';
select cron.schedule('dry-hop-reminders', '*/10 * * * *', 'select public.check_dry_hops()');

-- ---------- CYD: show a due dry hop ----------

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

  -- Test mode: a manual setpoint wins over everything until it expires
  select * into ov from public.controller_override
   where device = rec.device and expires_at > now();
  if found then
    update public.readings set target_temp = ov.setpoint where id = rec.id;
    return jsonb_build_object('n', 'TEST MODE', 't', ov.setpoint, 'tol', coalesce(tol_set, 0.5), 'm', 1);
  end if;

  if rec.batch_id is null then
    return jsonb_strip_nulls(jsonb_build_object('n', 'No batch', 'tol', tol_set));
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
    -- g: Pill gravity after the batch's pill_gravity_scale, only when a correction applies
    'g', case when rec.gravity_raw is not null then rec.gravity end,
    'd', floor(extract(epoch from (now() - b.started_at)) / 86400)::int + 1,
    't', rec.target_temp,
    'tol', coalesce(tol_set, b.temp_tolerance),
    's', case when b.profile is not null then rec.step_index + 1 end,
    'ns', case when b.profile is not null then jsonb_array_length(b.profile) end,
    'dh', dh
  ));
end $function$;

-- Beer colour for the keezer pint glass. NULL = the app works it out from the beer's name.
alter table public.kegs add column if not exists colour text
  check (colour is null or colour ~ '^#[0-9A-Fa-f]{6}$');

-- Expose it on keg_status (new column added on the end so the view can be replaced in place)
do $$
declare d text := pg_get_viewdef('public.keg_status'::regclass, true);
begin
  if position('AS colour' in d) = 0 then
    d := replace(d, ' AS level_rose' || E'\n' || '   FROM base b',
                    ' AS level_rose,' || E'\n' || '    (b.k).colour AS colour' || E'\n' || '   FROM base b');
    if position('AS colour' in d) = 0 then
      raise exception 'keg_status definition not in the expected shape';
    end if;
    execute 'create or replace view public.keg_status with (security_invoker = true) as ' || d;
  end if;
end $$;

-- rack_keg gains an optional colour (same body otherwise)
drop function if exists public.rack_keg(smallint, text, numeric, numeric, bigint);
create function public.rack_keg(p_slot smallint, p_name text, p_litres numeric, p_capacity numeric default 19,
                                p_batch_id bigint default null, p_colour text default null)
returns public.kegs
language plpgsql
set search_path to 'public'
as $function$
declare k public.kegs;
begin
  update public.kegs set emptied_at = now() where slot = p_slot and emptied_at is null;
  insert into public.kegs (slot, name, start_litres, capacity_litres, batch_id, colour)
  values (p_slot, coalesce(nullif(trim(p_name), ''), 'Keg'), p_litres, coalesce(p_capacity, 19), p_batch_id, p_colour)
  returning * into k;
  return k;
end $function$;

revoke all on function public.rack_keg(smallint, text, numeric, numeric, bigint, text) from public, anon;
grant execute on function public.rack_keg(smallint, text, numeric, numeric, bigint, text) to authenticated, service_role;

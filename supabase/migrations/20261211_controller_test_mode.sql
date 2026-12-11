-- Applied via Supabase MCP on 2026-12-11: controller_override table + log_reading returns the manual
-- setpoint ('t', 'n' = 'TEST MODE', 'm' = 1) while an override is active.
-- See the live definition with: select pg_get_functiondef('public.log_reading(jsonb)'::regprocedure);
create table if not exists public.controller_override (
  device text primary key default 'fermentation-controller',
  setpoint numeric not null check (setpoint between -5 and 40),
  expires_at timestamptz not null,
  updated_at timestamptz not null default now()
);

-- Tolerance setting (applied 2026-12-11): set from the Test mode panel, used in test AND live mode.
create table if not exists public.controller_settings (
  device text primary key default 'fermentation-controller',
  tolerance numeric not null check (tolerance between 0.1 and 5),
  updated_at timestamptz not null default now()
);

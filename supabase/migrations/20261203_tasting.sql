-- Tasting notes and BJCP styles
-- 1. A BJCP 2021 style on each batch (e.g. '5D' = German Pils). Optional.
alter table public.batches add column if not exists bjcp_style text
  check (bjcp_style is null or bjcp_style ~ '^[0-9]{1,2}[A-Z]$');

-- 2. Tasting scores on a note: { scores: {clarity: 1-5, ...}, tags: [...], faults: [...], stars: 1-5, again: 'yes'|'tweak'|'no' }
alter table public.batch_notes add column if not exists tasting jsonb
  check (tasting is null or jsonb_typeof(tasting) = 'object');

-- 3. A tasting can be saved without any written note
alter table public.batch_notes drop constraint if exists batch_notes_body_check;
alter table public.batch_notes add constraint batch_notes_body_check
  check (length(body) <= 5000 and (length(body) >= 1 or tasting is not null));

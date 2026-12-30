-- crf_apparel_orders carried two CHECK constraints with identical bodies on
-- artwork_status. One is enough; the other cost a redundant check on every
-- write. The named-by-hand one goes, leaving the one Postgres generated with
-- the column.
alter table public.crf_apparel_orders
  drop constraint if exists crf_apparel_artwork_status_chk;

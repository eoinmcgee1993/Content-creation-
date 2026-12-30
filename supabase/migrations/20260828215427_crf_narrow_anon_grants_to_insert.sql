-- Defence in depth. Row level security already stops the browser reading or
-- changing orders, but the table grants were still wide open: anon held
-- SELECT, UPDATE and DELETE, and only RLS was holding them back. If anyone
-- later adds a permissive SELECT policy for convenience, or RLS is toggled
-- off during debugging, customer orders -- including children's names on club
-- rosters -- become readable in that instant.
--
-- crf_config already has grants revoked entirely, which is the pattern. This
-- brings the order tables in line: the browser keeps exactly the one privilege
-- it needs, INSERT, and nothing else.

revoke select, update, delete, truncate, references, trigger
  on public.crf_orders, public.crf_apparel_orders, public.crf_order_files
  from anon, authenticated;

grant insert
  on public.crf_orders, public.crf_apparel_orders, public.crf_order_files
  to anon;

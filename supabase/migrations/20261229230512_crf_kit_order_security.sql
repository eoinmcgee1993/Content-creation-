-- Kit orders must be created by the service-role order function.
-- create-kit-order checks the artwork file, the order id and the rate limit.
-- An insert straight from the browser skips all three. The storefront has not
-- used one since it moved to that function on 2 December 2026.
revoke insert on public.crf_orders, public.crf_order_files from anon, authenticated;
drop policy if exists crf_orders_anon_insert on public.crf_orders;
drop policy if exists crf_order_files_anon_insert on public.crf_order_files;

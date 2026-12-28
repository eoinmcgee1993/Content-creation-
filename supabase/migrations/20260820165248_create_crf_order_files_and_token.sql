-- Order IDs are 'CRF-' + a base36 timestamp, so they are guessable. The
-- customer's claim on their file is this token instead: generated in their
-- browser with crypto.randomUUID(), never displayed to anyone else.
alter table public.crf_orders
  add column download_token uuid;

create unique index crf_orders_download_token_idx
  on public.crf_orders (download_token)
  where download_token is not null;

-- The finished SVG, held server-side so it can be withheld until payment
-- verifies. Separate table so the (large) file never rides along with order
-- queries.
create table public.crf_order_files (
  order_id   text primary key references public.crf_orders(id) on delete cascade,
  svg        text not null,
  bytes      integer generated always as (length(svg)) stored,
  created_at timestamptz not null default now()
);

alter table public.crf_order_files enable row level security;

-- The browser may deposit its file and nothing else. No SELECT policy exists,
-- so it can never read one back — that is the download function's job, and only
-- for a paid order.
grant insert on public.crf_order_files to anon;

create policy crf_order_files_anon_insert on public.crf_order_files
  for insert to anon with check (true);

comment on table public.crf_order_files is
  'Generated kit SVGs. Write-only for the browser; released by the kit-download Edge Function only when the matching order is paid.';

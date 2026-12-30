-- EdgeVault schema: tables, triggers, row-level security and grants.
--
-- Replace {{PREFIX}} with your own prefix here and in supabase/functions/ and
-- client-pattern/ before running it (one find-and-replace; see SETUP.md).

-- ── Tables ──────────────────────────────────────────────────────────────────

-- The browser makes the id and download_token with crypto.randomUUID() and is
-- the only place the token is kept. That is safe: the token unlocks a file only
-- once the order is paid, and nothing the browser sends can make it paid.
create table public.{{PREFIX}}_orders (
  id                    text primary key,
  created_at            timestamptz not null default now(),
  model                 text not null,
  fulfilment            text not null check (fulfilment in ('physical','digital')),
  customer_name         text not null,
  customer_email        text not null,
  notes                 text,
  zones                 jsonb not null default '{}'::jsonb,
  payment_status        text not null default 'unpaid'
                          check (payment_status in ('unpaid','paid','refunded')),
  stripe_session_id     text,
  stripe_payment_intent text,
  paid_at               timestamptz,
  download_token        uuid not null unique
);

-- One file per order. order_id is the primary key because kit-download expects
-- a single row and fails on two.
create table public.{{PREFIX}}_order_files (
  order_id   text primary key references public.{{PREFIX}}_orders(id) on delete cascade,
  svg        text not null,
  -- Worked out by Postgres. Do not send it: an insert that names it is refused.
  bytes      integer generated always as (length(svg)) stored,
  created_at timestamptz not null default now()
);

-- Written only by create-apparel-order, which sets the price itself.
create table public.{{PREFIX}}_apparel_orders (
  id                     text primary key,
  created_at             timestamptz not null default now(),
  garment                text not null,
  club_name              text,
  customer_name          text not null,
  customer_email         text not null,
  notes                  text,
  zones                  jsonb not null default '{}'::jsonb,
  roster                 jsonb not null default '[]'::jsonb,
  -- Money is in whole minor units (cents, satang), never a float.
  unit_count             integer not null check (unit_count >= 0),
  unit_price_cents       integer not null check (unit_price_cents >= 0),
  total_cents            integer not null check (total_cents >= 0),
  currency               text not null default 'THB' check (currency in ('THB','USD')),
  fx_usd_per_thb         numeric(10,6),
  payment_status         text not null default 'unpaid'
                           check (payment_status in ('unpaid','paid','refunded')),
  stripe_session_id      text,
  stripe_payment_intent  text,
  paid_at                timestamptz,
  artwork_status         text not null default 'pending'
                           check (artwork_status in ('pending','approved','changes_requested')),
  artwork_note           text,
  artwork_reviewed_at    timestamptz,
  approval_email_sent_at timestamptz,
  approval_token         uuid not null,
  download_token         uuid not null unique
);

-- Every secret the functions use, as key/value rows.
create table public.{{PREFIX}}_config (
  key        text primary key,
  value      text not null,
  updated_at timestamptz not null default now()
);

create table public.{{PREFIX}}_order_rate_limits (
  ip_hash       text not null,
  window_start  timestamptz not null,
  request_count integer not null default 0 check (request_count >= 0),
  primary key (ip_hash, window_start)
);

create index {{PREFIX}}_orders_status_idx on public.{{PREFIX}}_orders (payment_status, created_at desc);
create index {{PREFIX}}_apparel_orders_status_idx on public.{{PREFIX}}_apparel_orders (payment_status, created_at desc);
create index {{PREFIX}}_order_rate_limits_window_idx on public.{{PREFIX}}_order_rate_limits (window_start);

-- ── Triggers: no insert can arrive already paid or already approved ─────────

-- Whoever can INSERT can choose every value in the row, and the RLS policy below
-- accepts any row. Without this trigger anyone could post payment_status 'paid'
-- with a token of their own and collect the file for free.
create function public.{{PREFIX}}_orders_force_unpaid()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.payment_status        := 'unpaid';
  new.stripe_session_id     := null;
  new.stripe_payment_intent := null;
  new.paid_at               := null;
  return new;
end;
$$;

create trigger {{PREFIX}}_orders_force_unpaid_trg
  before insert on public.{{PREFIX}}_orders
  for each row execute function public.{{PREFIX}}_orders_force_unpaid();

create function public.{{PREFIX}}_apparel_force_unpaid()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.payment_status         := 'unpaid';
  new.stripe_session_id      := null;
  new.stripe_payment_intent  := null;
  new.paid_at                := null;
  new.artwork_status         := 'pending';
  new.artwork_note           := null;
  new.artwork_reviewed_at    := null;
  new.approval_email_sent_at := null;
  return new;
end;
$$;

create trigger {{PREFIX}}_apparel_force_unpaid_trg
  before insert on public.{{PREFIX}}_apparel_orders
  for each row execute function public.{{PREFIX}}_apparel_force_unpaid();

-- ── Row-level security and grants: two layers, same rule ────────────────────

alter table public.{{PREFIX}}_orders            enable row level security;
alter table public.{{PREFIX}}_order_files       enable row level security;
alter table public.{{PREFIX}}_apparel_orders    enable row level security;
alter table public.{{PREFIX}}_config            enable row level security;
alter table public.{{PREFIX}}_order_rate_limits enable row level security;

-- Supabase grants new tables to anon and authenticated by default. Take it all
-- back, then give the browser the one thing it needs.
revoke all on public.{{PREFIX}}_orders, public.{{PREFIX}}_order_files,
              public.{{PREFIX}}_apparel_orders, public.{{PREFIX}}_config,
              public.{{PREFIX}}_order_rate_limits
  from public, anon, authenticated;

grant insert on public.{{PREFIX}}_orders, public.{{PREFIX}}_order_files to anon;

create policy {{PREFIX}}_orders_anon_insert on public.{{PREFIX}}_orders
  for insert to anon with check (true);
create policy {{PREFIX}}_order_files_anon_insert on public.{{PREFIX}}_order_files
  for insert to anon with check (true);
-- The other three tables get no policy and no grant. That is deliberate.

grant all on public.{{PREFIX}}_orders, public.{{PREFIX}}_order_files,
             public.{{PREFIX}}_apparel_orders, public.{{PREFIX}}_config,
             public.{{PREFIX}}_order_rate_limits
  to service_role;

-- ── Rate limit used by create-apparel-order ─────────────────────────────────

create function public.consume_{{PREFIX}}_order_rate_limit(
  p_ip_hash text, p_limit integer, p_window_seconds integer
)
returns table(allowed boolean, retry_after_seconds integer)
language plpgsql security invoker set search_path = '' as $$
declare
  v_window_start timestamptz;
  v_count integer;
begin
  if p_ip_hash is null or length(p_ip_hash) <> 64 then
    raise exception 'A SHA-256 IP hash is required';
  end if;
  if p_limit < 1 or p_window_seconds < 1 then
    raise exception 'Rate limit parameters must be positive';
  end if;

  v_window_start := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);

  insert into public.{{PREFIX}}_order_rate_limits (ip_hash, window_start, request_count)
  values (p_ip_hash, v_window_start, 1)
  on conflict (ip_hash, window_start)
  do update set request_count = public.{{PREFIX}}_order_rate_limits.request_count + 1
  returning request_count into v_count;

  delete from public.{{PREFIX}}_order_rate_limits where window_start < now() - interval '2 days';

  return query select v_count <= p_limit,
    greatest(1, ceil(p_window_seconds - extract(epoch from (now() - v_window_start)))::integer);
end;
$$;

revoke all on function public.consume_{{PREFIX}}_order_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_{{PREFIX}}_order_rate_limit(text, integer, integer) to service_role;

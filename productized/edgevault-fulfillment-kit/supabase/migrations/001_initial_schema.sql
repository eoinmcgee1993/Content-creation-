-- EdgeVault fulfillment kit — schema, access control, and the triggers that
-- make the whole thing safe.
--
-- Replace {{PREFIX}} throughout before running this (one case-sensitive
-- find-and-replace over this file).
--
-- The columns here are not a suggestion: they are what the six functions
-- actually select, update and insert. Rename one and that function breaks.
-- The grants are deliberately narrower than they look like they should be,
-- and the two BEFORE INSERT triggers are the only reason the browser can be
-- trusted with an INSERT at all.

-- ── Tables ────────────────────────────────────────────────────────────────

create table if not exists public.{{PREFIX}}_orders (
  id                    uuid primary key default gen_random_uuid(),
  created_at            timestamptz not null default now(),
  model                 text,
  fulfilment            text not null default 'digital'
                          check (fulfilment in ('digital','physical')),
  customer_name         text,
  customer_email        text not null,
  notes                 text,
  zones                 jsonb not null default '{}'::jsonb,

  -- Server-owned. The browser may send these; the trigger below discards
  -- them. Never trust a value that arrived over PostgREST.
  payment_status        text not null default 'unpaid'
                          check (payment_status in ('unpaid','paid','refunded')),
  stripe_session_id     text,
  stripe_payment_intent text,
  paid_at               timestamptz,
  download_token        uuid not null default gen_random_uuid()
);

create table if not exists public.{{PREFIX}}_order_files (
  order_id   uuid primary key
               references public.{{PREFIX}}_orders(id) on delete cascade,
  created_at timestamptz not null default now(),
  svg        text not null
);
-- order_id is the PRIMARY KEY, not merely a foreign key, and that is the
-- point. kit-download fetches the deliverable with .maybeSingle(), which
-- ERRORS when more than one row matches. Without this constraint anyone who
-- can guess an order id inserts a second file row and that customer's
-- download returns 500 for ever — a paid order nobody can fulfil. The "paid
-- order missing its file" standing check does not catch it either, because a
-- row does exist.

create table if not exists public.{{PREFIX}}_apparel_orders (
  id                      uuid primary key default gen_random_uuid(),
  created_at              timestamptz not null default now(),
  garment                 text not null,
  club_name               text,
  customer_name           text,
  customer_email          text not null,
  notes                   text,
  zones                   jsonb not null default '{}'::jsonb,
  roster                  jsonb not null default '[]'::jsonb,

  -- Integer minor units. Never floats for money.
  unit_count              integer not null check (unit_count > 0),
  unit_price_cents        integer not null check (unit_price_cents >= 0),
  total_cents             integer not null check (total_cents >= 0),
  currency                text    not null default 'THB',
  fx_usd_per_thb          numeric,

  payment_status          text not null default 'unpaid'
                            check (payment_status in ('unpaid','paid','refunded')),
  paid_at                 timestamptz,

  -- Server-owned, same reasoning as the payment block above.
  approval_token          uuid not null default gen_random_uuid(),
  artwork_status          text not null default 'pending'
                            check (artwork_status in ('pending','approved','rejected')),
  artwork_note            text,
  artwork_reviewed_at     timestamptz,
  approval_email_sent_at  timestamptz
);

create table if not exists public.{{PREFIX}}_config (
  key        text primary key,
  value      text not null,
  updated_at timestamptz not null default now()
);

-- ── Row level security ────────────────────────────────────────────────────

alter table public.{{PREFIX}}_orders         enable row level security;
alter table public.{{PREFIX}}_order_files    enable row level security;
alter table public.{{PREFIX}}_apparel_orders enable row level security;
alter table public.{{PREFIX}}_config         enable row level security;

revoke all on public.{{PREFIX}}_orders,
              public.{{PREFIX}}_order_files,
              public.{{PREFIX}}_apparel_orders,
              public.{{PREFIX}}_config
  from anon, authenticated;

-- INSERT only, and only for anon. The grant and the policy must name the same
-- roles: granting `authenticated` as well hands a signed-in session a
-- privilege RLS then refuses, and SETUP.md's verify query filters on
-- grantee = 'anon', so that stray grant would never appear in the check this
-- kit tells you to trust.
grant insert on public.{{PREFIX}}_orders         to anon;
grant insert on public.{{PREFIX}}_order_files    to anon;
grant insert on public.{{PREFIX}}_apparel_orders to anon;

create policy {{PREFIX}}_orders_anon_insert
  on public.{{PREFIX}}_orders         for insert to anon with check (true);
create policy {{PREFIX}}_order_files_anon_insert
  on public.{{PREFIX}}_order_files    for insert to anon with check (true);
create policy {{PREFIX}}_apparel_anon_insert
  on public.{{PREFIX}}_apparel_orders for insert to anon with check (true);

-- {{PREFIX}}_config gets NO policy and NO grant. RLS is on and nothing can
-- satisfy it, so only a service-role client inside an Edge Function reads it.
-- That is deliberate: it is where every secret lives.

-- ── The triggers that make `with check (true)` safe ───────────────────────
--
-- The policies accept any row, because a customer has no account and cannot
-- be identified at INSERT time. What stops a crafted request is that the
-- server overwrites every column deciding money or approval, on every insert,
-- whatever arrived.
--
-- Without these, the client flow — browser inserts the order, browser inserts
-- the file — lets anyone POST a row that already says payment_status 'paid'
-- with a download_token they chose, insert a matching file row, and collect
-- the deliverable without paying. No policy can prevent that. Only this can.

create or replace function public.{{PREFIX}}_force_unpaid()
returns trigger language plpgsql as $$
begin
  new.payment_status        := 'unpaid';
  new.stripe_session_id     := null;
  new.stripe_payment_intent := null;
  new.paid_at               := null;
  -- Generated here, never accepted from the caller: a token the client chose
  -- is a token an attacker chose.
  new.download_token        := gen_random_uuid();
  return new;
end $$;

drop trigger if exists {{PREFIX}}_orders_force_unpaid on public.{{PREFIX}}_orders;
create trigger {{PREFIX}}_orders_force_unpaid
  before insert on public.{{PREFIX}}_orders
  for each row execute function public.{{PREFIX}}_force_unpaid();

create or replace function public.{{PREFIX}}_force_pending()
returns trigger language plpgsql as $$
begin
  new.payment_status         := 'unpaid';
  new.paid_at                := null;
  new.artwork_status         := 'pending';
  new.artwork_note           := null;
  new.artwork_reviewed_at    := null;
  new.approval_email_sent_at := null;
  new.approval_token         := gen_random_uuid();
  return new;
end $$;

drop trigger if exists {{PREFIX}}_apparel_force_pending on public.{{PREFIX}}_apparel_orders;
create trigger {{PREFIX}}_apparel_force_pending
  before insert on public.{{PREFIX}}_apparel_orders
  for each row execute function public.{{PREFIX}}_force_pending();

-- The browser never learns download_token or approval_token: anon holds
-- INSERT and no SELECT, so it cannot read back the row it just wrote. The
-- token reaches the customer only in the email your function sends after
-- Stripe confirms.

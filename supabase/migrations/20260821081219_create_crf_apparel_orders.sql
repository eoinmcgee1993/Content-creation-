-- Custom racewear / team kit orders. Same trust model as crf_orders: the
-- browser may INSERT only, payment fields are server-set from a verified
-- Stripe webhook, and the roster rides with the order so a club never has to
-- sort names and sizes out over email afterwards.
create table public.crf_apparel_orders (
  id                     text primary key,
  created_at             timestamptz not null default now(),
  garment                text not null,
  club_name              text,
  customer_name          text not null,
  customer_email         text not null,
  notes                  text,

  -- design placement per zone (chest / back / sleeve), same shape as the bike kit
  zones                  jsonb not null default '{}'::jsonb,

  -- [{name, number, size, qty}] — the thing Thrila makes you do over email
  roster                 jsonb not null default '[]'::jsonb,
  unit_count             integer not null default 0 check (unit_count >= 0),
  unit_price_cents       integer not null default 0 check (unit_price_cents >= 0),
  total_cents            integer not null default 0 check (total_cents >= 0),

  shipping_address       jsonb,
  download_token         uuid,

  payment_status         text not null default 'unpaid'
                           check (payment_status in ('unpaid','paid','refunded')),
  stripe_session_id      text,
  stripe_payment_intent  text,
  paid_at                timestamptz,

  -- artwork approval, which Thrila does by email after payment
  artwork_status         text not null default 'pending'
                           check (artwork_status in ('pending','approved','changes_requested')),
  artwork_note           text
);

create unique index crf_apparel_orders_token_idx
  on public.crf_apparel_orders (download_token) where download_token is not null;
create index crf_apparel_orders_status_idx
  on public.crf_apparel_orders (payment_status, created_at desc);

alter table public.crf_apparel_orders enable row level security;

grant insert on public.crf_apparel_orders to anon;

create policy crf_apparel_orders_anon_insert on public.crf_apparel_orders
  for insert to anon with check (true);

-- Same defence as the bike kit: a crafted insert cannot self-declare paid,
-- and cannot pre-approve its own artwork.
create or replace function public.crf_apparel_force_unpaid()
returns trigger language plpgsql as $$
begin
  new.payment_status        := 'unpaid';
  new.stripe_session_id     := null;
  new.stripe_payment_intent := null;
  new.paid_at               := null;
  new.artwork_status        := 'pending';
  return new;
end;
$$;

create trigger crf_apparel_force_unpaid_trg
  before insert on public.crf_apparel_orders
  for each row execute function public.crf_apparel_force_unpaid();

comment on table public.crf_apparel_orders is
  'Custom racewear orders for CRF Garage. Browser INSERT-only; payment and artwork approval are server-controlled.';

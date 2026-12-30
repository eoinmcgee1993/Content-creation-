create table public.crf_orders (
  id                     text primary key,
  created_at             timestamptz not null default now(),
  model                  text not null,
  fulfilment             text not null check (fulfilment in ('physical','digital')),
  customer_name          text not null,
  customer_email         text not null,
  notes                  text,
  zones                  jsonb not null default '{}'::jsonb,
  shipping_address       jsonb,
  payment_status         text not null default 'unpaid'
                           check (payment_status in ('unpaid','paid','refunded')),
  stripe_session_id      text,
  stripe_payment_intent  text,
  paid_at                timestamptz
);

comment on table public.crf_orders is
  'Orders from the CRF Garage kit builder. The browser may only INSERT; payment fields are set server-side from a verified Stripe webhook.';

alter table public.crf_orders enable row level security;

-- The browser holds only the anon key. It may create an order and nothing else:
-- no SELECT (so orders cannot be enumerated), no UPDATE, no DELETE.
grant insert on public.crf_orders to anon;

create policy crf_orders_anon_insert on public.crf_orders
  for insert to anon with check (true);

-- Defence in depth: even though anon has no UPDATE, force payment fields to safe
-- values on insert so a crafted request cannot self-declare an order as paid.
create or replace function public.crf_orders_force_unpaid()
returns trigger
language plpgsql
as $$
begin
  new.payment_status        := 'unpaid';
  new.stripe_session_id     := null;
  new.stripe_payment_intent := null;
  new.paid_at               := null;
  return new;
end;
$$;

create trigger crf_orders_force_unpaid_trg
  before insert on public.crf_orders
  for each row execute function public.crf_orders_force_unpaid();

create index crf_orders_email_idx  on public.crf_orders (customer_email);
create index crf_orders_status_idx on public.crf_orders (payment_status, created_at desc);

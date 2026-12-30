-- Prices are quoted in Thai baht for the Thai market. The *_cents columns hold
-- MINOR units of whichever currency this row is in (satang for THB, cents for
-- USD), so the currency has to travel with the amount.
alter table public.crf_apparel_orders
  add column currency text not null default 'THB'
    check (currency in ('THB','USD')),
  add column fx_usd_per_thb numeric(10,6);

comment on column public.crf_apparel_orders.unit_price_cents is
  'Minor units of the row currency (satang for THB, cents for USD).';
comment on column public.crf_apparel_orders.fx_usd_per_thb is
  'THB per 1 USD at the time of quoting, recorded so a historic order can be reconciled after the rate moves.';

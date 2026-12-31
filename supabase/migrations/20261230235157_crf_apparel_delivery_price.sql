-- What the customer was charged for delivery. total_cents includes it.
-- create-apparel-order works it out from the country and the garment count.
alter table public.crf_apparel_orders
  add column if not exists delivery_cents integer not null default 0
  check (delivery_cents >= 0);

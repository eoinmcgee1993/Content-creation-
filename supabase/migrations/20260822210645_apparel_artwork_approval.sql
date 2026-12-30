-- The racewear page promises "we email you to approve it, you pay after
-- approval". Nothing recorded that approval. This makes it real: an order
-- carries an approval token issued in the customer's browser, and the
-- approval decision can only be written server-side by the edge function.

alter table public.crf_apparel_orders
  add column if not exists approval_token uuid,
  add column if not exists artwork_reviewed_at timestamptz;

-- Only these three states are meaningful; anything else is a bug.
alter table public.crf_apparel_orders
  drop constraint if exists crf_apparel_artwork_status_chk;
alter table public.crf_apparel_orders
  add constraint crf_apparel_artwork_status_chk
  check (artwork_status in ('pending','approved','changes_requested'));

-- A browser may set its own approval token on insert (it is that customer's
-- own secret), but must never be able to set the outcome or the review time.
create or replace function public.crf_apparel_force_unpaid()
returns trigger
language plpgsql
set search_path to ''
as $function$
begin
  new.payment_status        := 'unpaid';
  new.stripe_session_id     := null;
  new.stripe_payment_intent := null;
  new.paid_at               := null;
  new.artwork_status        := 'pending';
  new.artwork_reviewed_at   := null;
  new.artwork_note          := null;
  return new;
end;
$function$;

create index if not exists crf_apparel_orders_approval_idx
  on public.crf_apparel_orders (id, approval_token);

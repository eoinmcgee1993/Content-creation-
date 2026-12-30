-- Records that the approval email went out, so apparel-notify sends once and
-- a repeat call cannot be used to mail the customer over and over.
-- Additive and nullable: existing rows read as "never sent".
alter table public.crf_apparel_orders
  add column if not exists approval_email_sent_at timestamptz;

-- The insert trigger already forces the artwork block to a clean state on
-- every insert. This belongs with it: a browser must not be able to claim the
-- mail was already sent and so suppress it.
create or replace function public.crf_apparel_force_unpaid()
returns trigger language plpgsql set search_path to '' as $$
begin
  new.payment_status          := 'unpaid';
  new.stripe_session_id       := null;
  new.stripe_payment_intent   := null;
  new.paid_at                 := null;
  new.artwork_status          := 'pending';
  new.artwork_reviewed_at     := null;
  new.artwork_note            := null;
  new.approval_email_sent_at  := null;
  return new;
end;
$$;

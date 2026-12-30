-- Supabase's linter flagged both CRF trigger functions for a mutable
-- search_path. With no search_path pinned, anything the function resolves by
-- bare name could be shadowed by an object in an earlier schema. Low risk for
-- plain assignments, but free to close: pin an empty search_path so every
-- lookup must be schema-qualified.
create or replace function public.crf_orders_force_unpaid()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.payment_status        := 'unpaid';
  new.stripe_session_id     := null;
  new.stripe_payment_intent := null;
  new.paid_at               := null;
  return new;
end;
$$;

create or replace function public.crf_apparel_force_unpaid()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.payment_status        := 'unpaid';
  new.stripe_session_id     := null;
  new.stripe_payment_intent := null;
  new.paid_at               := null;
  new.artwork_status        := 'pending';
  return new;
end;
$$;

-- Server-side secrets for the CRF Garage webhook. RLS is on and NO policy is
-- created, so anon and authenticated can never read this table. Only the
-- service role (which bypasses RLS) can, and that key exists only inside the
-- Edge Function runtime — never in the browser.
create table public.crf_config (
  key        text primary key,
  value      text not null,
  updated_at timestamptz not null default now()
);

alter table public.crf_config enable row level security;

revoke all on public.crf_config from anon, authenticated;

comment on table public.crf_config is
  'Server-only secrets (e.g. Stripe webhook signing secret). No RLS policy exists by design: unreachable from any browser key.';

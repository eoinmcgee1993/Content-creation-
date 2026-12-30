# Setup

Twenty to thirty minutes if you already have Supabase and Stripe accounts.
Follow the steps in order — later steps depend on earlier ones.

## Before you start

- A Supabase project (free tier is fine to start).
- A Stripe account. Test mode is fine until step 8.
- The [Supabase CLI](https://supabase.com/docs/guides/cli) installed, or
  willingness to run SQL and deploy functions from the dashboard instead.
- Your own short table prefix chosen — used as `{{PREFIX}}` below. Examples:
  `shop`, `kit`, `store`.

**Do this first:** replace `{{PREFIX}}` with your chosen prefix in every file
under `supabase/` and `client-pattern/`. Use lowercase letters. One
find-and-replace gets all of it. The SQL in this guide uses the same
placeholder, so replace it here too and you can paste the blocks as they are.

## 1. Create the database objects

Run the migration in `supabase/migrations/` against your project (via
`supabase db push`, or paste it into the SQL editor in the dashboard). It
creates:

- `{{PREFIX}}_orders` — one row per order: id, customer details, a `zones`/
  payload `jsonb` column for whatever you're customizing, and the payment
  block (`payment_status`, `stripe_session_id`, `stripe_payment_intent`,
  `paid_at`, `download_token`).
- `{{PREFIX}}_order_files` — the deliverable, one row per order,
  `ON DELETE CASCADE` back to the order.
- `{{PREFIX}}_apparel_orders` — made-to-order work: priced by the server, then
  approved by the customer before anyone pays.
- `{{PREFIX}}_config` — every secret this system uses, as key/value rows.
  **Nothing goes in an environment variable or a repo file.**
- `{{PREFIX}}_order_rate_limits` — how many orders each (hashed) address has
  sent this hour. The limits are in the two `create-…-order` functions.

**Verify:** `select count(*) from {{PREFIX}}_orders;` returns `0`, not an
error.

## 2. Check that access is locked down

The migration already did this: row-level security on every table, no policies,
and every default grant taken back. The browser can reach the functions and
nothing else. Prove it before you continue.

**Verify the grants** — this must return no rows:

```sql
select table_name, privilege_type
from information_schema.role_table_grants
where table_schema = 'public'
  and grantee in ('anon', 'authenticated')
  and table_name like '{{PREFIX}}%';
```

**Verify the trigger** — this inserts an order that claims to be paid. It must
come back `unpaid` with no `paid_at`:

```sql
insert into public.{{PREFIX}}_orders
  (id, model, fulfilment, customer_name, customer_email, download_token, payment_status, paid_at)
values
  ('trigger-test', 'test', 'digital', 'Test', 'test@example.com', gen_random_uuid(), 'paid', now())
returning payment_status, paid_at;

delete from public.{{PREFIX}}_orders where id = 'trigger-test';
```

If either gives you anything else, stop and fix it before continuing. These are
the two facts the whole kit exists to protect. With a grant, anyone can fill your
database past the hourly limit. With a grant and no trigger, they can post an
order marked `paid` and download the file for nothing.

## 3. Deploy the Edge Functions

Before you deploy, open `create-kit-order/index.ts` and put the names of what you
sell in `PRODUCTS`. Anything else is refused, and your page sends the same name.
If you use the made-to-order flow, open `create-apparel-order/index.ts` too and
replace the example catalogue and prices at the top with yours.

Deploying uploads the file as it is, so if you change either list later, deploy
that function again.

```bash
supabase functions deploy create-kit-order          --no-verify-jwt
supabase functions deploy stripe-webhook          --no-verify-jwt
supabase functions deploy kit-download             --no-verify-jwt
supabase functions deploy apparel-approval          --no-verify-jwt
supabase functions deploy create-apparel-order      --no-verify-jwt
supabase functions deploy apparel-notify            --no-verify-jwt
supabase functions deploy admin-orders              --no-verify-jwt
```

(You can rename the functions, except that `create-apparel-order` calls
`apparel-notify` by name. The `--no-verify-jwt` flag is the important part. Stripe cannot present a Supabase
JWT, and your customers aren't signing in, so each function authenticates
itself instead — that's what the token/signature checks in the code are
doing.)

**Verify:** all seven report `ACTIVE` in the dashboard. A `POST` to `admin-orders`
with any key returns **401** while you haven't set an operator key yet (step 6).

## 4. Create the Stripe Payment Link

In the Stripe dashboard, create a Payment Link for what you're selling.
Note the link URL — your order page will append
`?client_reference_id=<order id>` to it before sending the customer there.
**This parameter is the only thing connecting a payment back to an order
row.** If your page drops it, payments succeed and nothing ever gets marked
paid.

Under **After payment**, choose to redirect customers to your download page.
Then copy the link's id: it starts `plink_` and is in the address bar when you
open the link in the dashboard. You need it in step 6.

## 5. Create the webhook endpoint

Stripe dashboard → Developers → Webhooks → add endpoint:

- URL: `https://<your-project>.supabase.co/functions/v1/stripe-webhook`
- Events: `checkout.session.completed` and
  `checkout.session.async_payment_succeeded`

You need both. Cards settle at once, so the first event is enough. Bank debits
and other slow methods settle days later, and only the second event says so.
Without it those customers pay and their file never unlocks.

Copy the signing secret (`whsec_...`) — you need it in the next step.

## 6. Write your secrets into the database

Nowhere else. Not an env var, not a `.env` file, not a CI secret.

```sql
insert into public.{{PREFIX}}_config (key, value) values
  ('stripe_webhook_secret', 'whsec_...'),
  ('stripe_payment_link_id', 'plink_...'),
  ('operator_key', '<a long random string you generate yourself>')
on conflict (key) do update set value = excluded.value, updated_at = now();
```

`stripe_payment_link_id` matters as much as the secret. Every Payment Link on
your Stripe account reports to the same webhook. Without this check, someone
could put your order id on your cheapest link and collect the expensive file.

Optional, only if you're using the email-notify function:

```sql
insert into public.{{PREFIX}}_config (key, value) values
  ('resend_api_key', 're_...'),
  ('notify_from', 'orders@yourdomain.com'),
  ('site_base_url', 'https://yourdomain.com')
on conflict (key) do update set value = excluded.value, updated_at = now();
```

The email links to `<site_base_url>/approve?order=…&token=…`. That page isn't in
the kit. It needs to call `apparel-approval` with `{order_id, token, action}`,
where `action` is `view`, `approve` or `request_changes`. The same link is worth
showing on screen after ordering, since email can fail.

Rotating any secret later is the same `INSERT ... ON CONFLICT` with a new
value. Nothing needs to be redeployed.

**Verify:** an unsigned `POST` to `stripe-webhook` returns **400**. A 500 means
one of the two Stripe rows is missing.

## 7. Wire up your page

In your static page (or wherever you call these from), you need:

- Your Supabase URL. No key: the page calls functions, which do their own
  checks, and can't reach the tables.
- The Payment Link URL from step 4.
- The Edge Function URLs (`https://<project>.supabase.co/functions/v1/<name>`).

The order of operations on the client:

1. `POST` to `create-kit-order` with `{product, customer_name, customer_email,
   svg}`, plus `notes` and `zones` if you use them. It saves the order and its
   file together and returns `{order_id, download_token}`.
2. Keep the token, because nothing will ever send it to you again.
3. Redirect to the Payment Link with `?client_reference_id=<order id>`
   appended.
4. Customer pays. Stripe calls `stripe-webhook`. Order flips to `paid`.
5. Customer returns to your site and calls `kit-download` with
   `{order_id, token}` — it 402s until Stripe has confirmed, then returns the
   file itself (not JSON).

`client-pattern/order-form.html` and `client-pattern/download.html` do
exactly this, unstyled, so you can see the calls before you build your own UI
around them. Fill in the constants at the top of each script.

## 8. Go live and test with a real card

Live mode has its own Payment Link and webhook endpoint, so repeat steps 4–6 with
the live ones: a new `whsec_` and a new `plink_`. Buy your own
product with a real card. Then refund it. Confirm:

- The order row shows `payment_status = 'paid'`, a `paid_at` timestamp, and a
  `stripe_session_id`.
- `kit-download` (or your equivalent) returns the file.
- The same call with a wrong token returns 404 — not a different error, not
  a 500, a 404, identical to what a wrong order id returns.

## Standing checks worth running periodically

These three queries should always return zero rows. If any of them ever
return a row, something upstream of them broke:

```sql
-- Paid, but Stripe never actually confirmed it
select id from {{PREFIX}}_orders
 where payment_status = 'paid' and stripe_session_id is null;

-- Approved, but nobody's review timestamp is attached
select id from {{PREFIX}}_apparel_orders
 where artwork_status = 'approved' and artwork_reviewed_at is null;

-- Paid, but there's no file to deliver
select o.id from {{PREFIX}}_orders o
  left join {{PREFIX}}_order_files f on f.order_id = o.id
 where o.payment_status = 'paid' and f.order_id is null;
```

## Troubleshooting

- **Webhook returns 400 for a real Stripe event.** Almost always the secret
  in `{{PREFIX}}_config` doesn't match the endpoint you created in step 5 —
  each endpoint gets its own `whsec_`. Re-copy it.
- **Webhook returns 200 but says `payment does not match this product`.** The
  `stripe_payment_link_id` row isn't the link the customer paid through. Test and
  live links have different ids.
- **Webhook returns 200 but says `payment has not settled yet`.** The customer
  used a slow method such as a bank debit. The order unlocks when Stripe sends
  `checkout.session.async_payment_succeeded`. If it never does, that event is
  missing from the endpoint in step 5.
- **Ordering returns 400 for a real design.** The file check allows shapes, text,
  gradients, filters and embedded pictures. It refuses `<style>`, animation,
  comments and anything loaded from the web. Put styles on the elements
  themselves, or add the tag to `DRAWING_TAGS`.
- **Ordering returns 429.** That address has sent five orders this hour. Change
  `p_limit` in `create-kit-order` if real customers hit it.
- **Payment succeeds but the order never flips to paid.** Check that
  `client_reference_id` actually made it onto the Payment Link URL (step 4).
  This is the single most common integration mistake with this pattern.
- **`admin-orders` always returns 401.** The operator key is either unset or
  doesn't match what you're sending — by design, an unset key means no
  access, never open access.

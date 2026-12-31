# Deployment blueprint

**Audience: a language model or an automation connector.** This file is written
to be pasted into a model's context, or read by an agent, together with the CRF
files in `supabase/migrations/` and `supabase/functions/`, as the complete
specification for standing this system up from nothing.

`blueprint.json` alongside this file carries the same plan as structured data:
resources, ordered steps, and post-conditions. Use the JSON to drive execution;
use this file for the function contracts and the reasoning behind each
constraint.

---

## 0. Instructions to the executing agent

Read this section before doing anything.

1. **Execute in the order given.** Steps 1–7 have real dependencies: the tables
   must exist before the grants, the grants before the functions, the functions
   before the Stripe endpoint, and the webhook secret must be in the database
   before the first payment is possible.
2. **Never weaken the access rules in §3 to make a later step easier.** If a
   step appears to need `SELECT` for the `anon` role, the step is wrong, not the
   rule. Every read of an order happens inside an Edge Function.
3. **Never commit a secret.** Every secret is a row in `crf_config` (§3.5), not a
   file, an environment variable or a CI variable.
4. **Substitute every `${...}` placeholder** from §1 before executing. Do not
   invent values for the legal fields in §6 — leave them blank and report them
   as outstanding. Fabricating a company address or a governing law in a privacy
   policy is a legal misstatement, not a placeholder.
5. **Verify after each step** using that step's assertion in §8. Do not continue
   past a failed assertion.
6. **Stop and ask** if: a table with the same name already exists and is
   non-empty; the Stripe account is in live mode and this is a rebuild; or any
   assertion in §8 fails twice.

---

## 1. Parameters

| Placeholder | Meaning | Where it comes from |
|---|---|---|
| `${SUPABASE_PROJECT_REF}` | Supabase project reference | Supabase dashboard |
| `${SUPABASE_URL}` | `https://${SUPABASE_PROJECT_REF}.supabase.co` | derived |
| `${SUPABASE_PUBLISHABLE_KEY}` | Anon/publishable key. Safe in page source — it can only INSERT | Supabase → Settings → API |
| `${STRIPE_PAYMENT_LINK}` | Payment Link URL for the digital kit | Stripe dashboard |
| `${STRIPE_WEBHOOK_SECRET}` | `whsec_…` for the endpoint created in step 5 | Stripe → Developers → Webhooks |
| `${SITE_HOST}` | Public hostname | domain registrar / Vercel |

Service-role key: injected into Edge Functions automatically as
`SUPABASE_SERVICE_ROLE_KEY`. Never place it in a page, a repository or a log.

---

## 2. Target architecture

Static pages → Edge Functions (service role) → Supabase Postgres, and Stripe. No server, no framework, no build step, no user accounts.

```
browser ──POST───▶ /functions/v1/create-kit-order
browser ──POST───▶ /functions/v1/create-apparel-order
browser ──POST───▶ /functions/v1/kit-download        (order_id + download_token, paid only)
browser ──POST───▶ /functions/v1/apparel-approval    (order_id + approval_token, artwork only)
browser ──POST───▶ /functions/v1/apparel-checkout    (order_id + approval_token, opens the card page)
Stripe  ──POST───▶ /functions/v1/stripe-webhook      (HMAC-SHA256 signed)
```

Invariant to preserve at every step: **the browser can create and can do nothing
else.**

---

## 3. Database

Postgres 15+, Supabase. **The SQL is in `supabase/migrations/`, not here.**
Apply every file with `crf` in its name, plus `add_currency_to_apparel_orders`
and `apparel_artwork_approval`, in filename order. Give those files to the
executing agent along with this document.

This section used to carry its own copy of the SQL. The copy said `bytes` was an
ordinary column when the real one is generated, `create-kit-order` was written
from the copy, and every kit order failed for four weeks. One source now.

What the migrations must leave behind:

### 3.1 Tables

| Table | Notes |
|---|---|
| `crf_orders` | Text id, no default. Holds `download_token` and the payment block |
| `crf_order_files` | One row per order, cascades from it. **`bytes` is generated: never insert it** |
| `crf_apparel_orders` | Text id. Prices in minor units. Holds both tokens, the artwork block and the payment block |
| `crf_config` | Key/value. The only place secrets live |
| `crf_ecu_leads` | Email capture on the ECU page |
| `crf_order_rate_limits` | Hashed caller address and hourly count, used through `consume_crf_order_rate_limit()` |

### 3.2 Indexes

Queue order `(payment_status, created_at desc)` on both order tables, unique
partial indexes on the download tokens, `(id, approval_token)` on racewear.

### 3.3 Triggers — the browser cannot set its own state

A client that can INSERT can choose the values it inserts, so a `BEFORE INSERT`
trigger on each order table overwrites the payment block, and on racewear the
artwork block too. The racewear trigger also issues the id and both tokens.

`set search_path to ''` is required on every one, not stylistic: without it a
schema earlier on the search path can shadow a referenced function.

### 3.4 RLS and grants — two independent layers

RLS is on for every table. `anon` may INSERT into `crf_ecu_leads`,
and holds nothing else anywhere. Orders are created only by Edge Functions.
`crf_config` and `crf_order_rate_limits` have **no policy and no grant**. That
is the point.

RLS and grants say the same thing twice on purpose. Either alone is sufficient;
the second exists for the day the first is edited by mistake.

### 3.5 Secrets

```sql
insert into public.crf_config (key, value)
values ('stripe_webhook_secret', '${STRIPE_WEBHOOK_SECRET}')
on conflict (key) do update set value = excluded.value, updated_at = now();
```

Rotation is that same statement with a new value. Nothing is redeployed.

The same table holds the rest, all optional and all inert while unset:

| Key | Enables |
|---|---|
| `resend_api_key` | the approval email |
| `notify_from` | its sender — needs a verified sending domain |
| `site_base_url` | the base the emailed approval link is built from |
| `operator_key` | the order desk |
| `stripe_secret_key` | racewear card payments. Use a restricted live key with only **Checkout Sessions: Write**, from the account that owns the webhook |

---

## 4. Edge Functions

All eight: Deno, `verify_jwt = false`, service-role client, CORS
`Access-Control-Allow-Origin: *` with `content-type` allowed and `POST,OPTIONS`.

`verify_jwt = false` is correct here and must not be "fixed". Stripe cannot
present a Supabase JWT, and customers are not signed in. Each function carries
its own authentication, specified below.

### 4.1 `stripe-webhook`

- **Authentication:** the `Stripe-Signature` header. Parse `t=<ts>,v1=<sig>`
  (there may be several `v1`). Compute HMAC-SHA256 over the exact string
  `` `${t}.${rawBody}` `` with the secret read from
  `crf_config.stripe_webhook_secret`. Compare in **constant time**. Reject if
  `|now − t| > 300` seconds.
- **Read the body as raw text before parsing.** The signature covers the bytes
  as sent; re-serialising the JSON invalidates it.
- **Acts only on** `type = 'checkout.session.completed'`, `payment_status =
  'paid'`, live mode, **the CRF Payment Link's own id, amount and currency**, and
  a well-formed `client_reference_id`. Without the link check, anyone could put a
  kit's order id on the cheapest link in the account. Anything else returns 200 with an `ignored` field — never an error, or Stripe retries
  forever.
- **Racewear** (`client_reference_id` starts `CRFA-`): acts only if the session id
  is the one `apparel-checkout` saved on that order, and the amount and currency
  match the row. A kit link with a racewear id typed into it matches neither.
- **Effect:** sets `payment_status='paid'`, `stripe_session_id`,
  `stripe_payment_intent`, `paid_at` on the matching `crf_orders` row.
- **On a database write failure return 500**, deliberately, so Stripe retries
  rather than dropping a real payment.

| Response | Meaning |
|---|---|
| 200 `{order, marked_paid}` | Processed |
| 200 `{ignored: …}` | Not an event we act on |
| 400 | Signature missing, malformed, stale, or mismatched |
| 500 | Secret unavailable, or the update failed |

### 4.2 `kit-download`

- **Request:** `POST {order_id: string, token: uuid}`
- **Authentication:** the pair. Select from `crf_orders` on
  `id = order_id AND download_token = token`. Validate the token against a UUID
  regex before querying.
- **Then:** require `payment_status = 'paid'`. Return the SVG from
  `crf_order_files` as `image/svg+xml` with
  `Content-Disposition: attachment` and `Cache-Control: no-store`.

| Response | Meaning |
|---|---|
| 200 | SVG body |
| 400 | Missing order id or malformed token |
| 402 | Order exists and matches, but is not paid |
| 404 | No match — **identical for a wrong token and a wrong order id** |

That last row is a requirement, not an implementation detail. Distinguishing
them turns the endpoint into an order-id oracle.

### 4.2b `apparel-checkout`

- **Request:** `POST {order_id, token: uuid}`. **Response:** `{url}`, the Stripe
  page to send the customer to. Amount, currency and return address never come
  from the request.
- **Authentication:** the pair `(id, approval_token)`.
- **Refuses (409)** unless the order is `approved` and `unpaid`.
- **One payable session per order.** An open session is handed out again; a
  completed one returns 409 while the webhook catches up; only an expired one is
  replaced. The id is saved with a compare-and-swap before the URL is returned.
- **Writes only** `stripe_session_id`. Never `payment_status`.
- **503** without `stripe_secret_key`; **502** if Stripe refuses or is down.
- `Stripe-Version` is pinned. Stripe removed `payment_method_types` from this call
  in `2026-09-30.endive`, so read its changelog before changing the version.

### 4.3 `apparel-approval`

- **Request:** `POST {order_id, token: uuid, action: 'view'|'approve'|'request_changes', note?: string}`
- **Authentication:** the pair `(id, approval_token)`.
- **`view`** returns the order **without** `approval_token` and without
  `download_token` in the selected columns.
- **`approve` / `request_changes`** write only `artwork_status`,
  `artwork_note` (trimmed to 2000 chars) and `artwork_reviewed_at`. This
  function must never write `payment_status` or any Stripe field.
- **Approval is one-way:** if `artwork_status` is already `approved`, return
  409. `changes_requested` may still be changed.

| Response | Meaning |
|---|---|
| 200 `{order, card_ready}` | Read or write succeeded. `card_ready` tells the page to show the Pay button |
| 400 | Bad JSON, missing pair, or unknown action |
| 404 | No match |
| 409 | Already approved |

---

### 4.3a `create-kit-order`

- **Request:** `POST {order_id, model, fulfilment, customer_name, customer_email,
  notes?, zones, svg}`
- **Authentication:** none, it is the public order endpoint. Five an hour per
  address, over which it returns 429.
- **Then:** validate the id shape, model, email and file, generate
  `download_token`, insert the order and then the file. If the file fails, delete
  the order.
- **The file:** 2 MB at most (2.5 MB for the whole request), and only the drawing
  tags listed in `DRAWING_TAGS`, with links that stay inside the file or are an
  embedded picture. If the builder or studio starts using a new tag, deploy this
  function with it first.
- **Response:** 201 `{order_id, download_token}`; 400 invalid; 409 id already
  used; 413 too large.

### 4.3b `create-apparel-order`

- **Request:** garment key, customer details, artwork metadata and roster.
- **Authentication:** public function endpoint; `anon` has no direct insert
  grant on `crf_apparel_orders`.
- **Then:** validate the garment, roster quantities, email and server-owned
  pricing; insert through the service-role client. The order id and both tokens
  are generated on the server.
- **Response:** `{order_id, approval_token, unit_price_cents, delivery_cents,
  total_cents, …}`. Caller-supplied ids, tokens and prices are ignored.
- **`shipping_address`:** `address`, `city`, `postcode`, `country`, `phone`. All
  required except `postcode`. The approval endpoint does not return it, because
  approval links get forwarded around a club; only the order desk shows it.
- **Delivery:** worked out here from `country` and the garment count, stored in
  `delivery_cents` and included in `total_cents`. "Thailand", "ไทย" and
  "ประเทศไทย" get the Thailand price; anything else is overseas.
- **`zones`:** `design` for a range order, or `colours` plus one entry per
  artwork placement. Each placement carries `preview`, a small JPEG; the
  customer's original file is not stored, so ask for it by email.
- **Limits:** 750 KB for the whole request, then 413; three orders an hour per
  address.

### 4.4 `apparel-notify`

- **Request:** `POST {order_id, token: uuid}`
- **Authentication:** the service-role key in `apikey`, **and** the pair `(id,
  approval_token)`. Internal: only `create-apparel-order` calls it.
- **Sends** the approval notification to `customer_email` from the
  authenticated order row, never to an address supplied in the request. The
  approval link is also shown on the confirmation page.
- **The link is built from `crf_config.site_base_url`**, never from the
  request, so a link you send cannot be made to point elsewhere.
- **Sends once.** Stamps `approval_email_sent_at`; a second call is a no-op.
  The insert trigger clears that column, so a browser cannot pre-set it to
  suppress the mail.
- With any of the three config rows unset, returns 200 `{sent: false, reason:
  "not_configured"}` and sends nothing.

### 4.5 `admin-orders`

- **Request:** `POST {key: string}`
- **Authentication:** SHA-256 digest comparison against
  `crf_config.operator_key`, so neither contents nor length leak by timing.
  **An unset key means no access, not open access.**
- **Read-only**, and selects no token columns. A queue view is not a place to
  hand out download or approval links.
- Returns both order queues plus counts, newest first, capped at 100 each.
  Racewear rows include `zones`, `roster` and `notes`, which say what to make,
  and `shipping_address`, which says where to send it.

---

## 5. Static site

Eight customer pages plus assets, plain HTML. They live in `public/` of
`eoinmcgee1993/crf-builder`.

```
public/
  index.html      # graphics kit builder  → /
  apparel.html    # racewear builder      → /apparel
  ecu.html        # ECU template builder  → /ecu
  mods.html       # modifications guide   → /mods
  approve.html    # artwork approval      → /approve
  desk.html       # operator queue view   → /desk (unlinked, noindex)
  sprockets.html  # gearing calculator    → /sprockets
  studio.html     # decal studio          → /studio
  privacy.html    # §6 — hold until filled
  terms.html      # §6 — hold until filled
  legal-details.js
  kits/           # preset artwork + thumbnails
  bike/           # turntable pictures and the engine that dresses them
```

Page-level constants to substitute:

| Page | Constant | Value |
|---|---|---|
| `index.html` | `SUPABASE_URL` | `${SUPABASE_URL}` |
| `index.html` | `SUPABASE_KEY` | `${SUPABASE_PUBLISHABLE_KEY}` |
| `index.html` | `STRIPE_LINKS.digital` | `${STRIPE_PAYMENT_LINK}` |
| `index.html` | order function | `${SUPABASE_URL}/functions/v1/create-kit-order` |
| `index.html` | `DOWNLOAD_FN` | `${SUPABASE_URL}/functions/v1/kit-download` |
| `apparel.html` | Supabase URL / key | as above |
| `apparel.html` | `CREATE_APPAREL_ORDER_FN` | `${SUPABASE_URL}/functions/v1/create-apparel-order` |
| `approve.html` | `FN` | `${SUPABASE_URL}/functions/v1/apparel-approval` |
| `approve.html` | `PAY_FN` | `${SUPABASE_URL}/functions/v1/apparel-checkout` |
| `ecu.html` | lead endpoint | `${SUPABASE_URL}/rest/v1/crf_ecu_leads` |
| `desk.html` | `FN` | `${SUPABASE_URL}/functions/v1/admin-orders` |

The publishable key in page source is correct and intended: it can call the
public functions and insert, and cannot read any CRF table.

**Checkout linking.** The kit page appends
`?client_reference_id=<order id>` to the Payment Link. That parameter is the
only thing connecting a Stripe payment back to an order row. If it is dropped,
payments succeed and no order is ever marked paid.

### Deploy

Push to `main` of `eoinmcgee1993/crf-builder`. Vercel builds and publishes it.
Extensionless routes come from `STATIC_PAGES` in `next.config.mjs`: a new page
needs its name added there.

Everything in `public/` is served, so the legal drafts stay in
`docs/crf/legal-drafts/` until §6 is satisfied.

---

## 6. Legal pages — do not fill these in

`legal-details.js` exports four values: `entity`, `address`, `email`, `law`.
They are facts about a real business. On a rebuild, an agent must leave them
blank and report them as outstanding.

The file marks blanks in red and shows a page-wide banner, so a partially
filled version is visibly broken rather than quietly wrong. Do not deploy
`privacy.html` or `terms.html` while that banner shows, and do not link them
from the other pages until they are live.

---

## 7. Ordered execution plan

| # | Step | Depends on | Assertion (§8) |
|---|---|---|---|
| 1 | Create Supabase project, record ref and publishable key | — | A1 |
| 2 | Apply the CRF migrations in filename order (§3) | 1 | A2 |
| 3 | Check the access rules (§3.4) | 2 | A3 |
| 4 | Deploy the eight Edge Functions, `verify_jwt=false` | 3 | A4 |
| 5 | Create the Stripe Payment Link and the webhook endpoint pointing at `${SUPABASE_URL}/functions/v1/stripe-webhook`, subscribed to `checkout.session.completed` | 4 | A5 |
| 6 | Write `${STRIPE_WEBHOOK_SECRET}` into `crf_config` (§3.5) | 5 | A6 |
| 7 | Substitute page constants (§5) and push to the Vercel-connected repository | 6 | A7 |
| 8 | End-to-end purchase with a real card, then refund | 7 | A8 |
| 9 | Legal pages — **human only** (§6) | — | A9 |

---

## 8. Assertions

Each must pass before the next step. A failure is a stop, not a retry loop.

- **A1** — `${SUPABASE_URL}/rest/v1/` responds.
- **A2** — All six tables exist; both trigger functions exist with
  `prosrc` containing `payment_status`; `select count(*) from crf_orders` = 0.
- **A3** — This returns exactly one row, `INSERT` on `crf_ecu_leads`:
  ```sql
  select table_name, privilege_type
  from information_schema.role_table_grants
  where table_schema='public' and grantee='anon' and table_name like 'crf%';
  ```
  And `crf_config` has RLS enabled with zero policies.
- **A4** — All eight functions report status `ACTIVE`. An unsigned POST to
  `stripe-webhook` returns **400**, not 500 and not 200. A POST to
  `admin-orders` with any key returns **401** while `operator_key` is unset.
- **A5** — Stripe shows the endpoint as enabled and a test delivery reaches the
  function (a test event will be rejected as unsigned or stale — that is the
  correct response and still proves reachability).
- **A6** — `select 1 from crf_config where key='stripe_webhook_secret'` returns
  a row, and the value starts `whsec_`.
- **A7** — Every page returns 200:
  ```bash
  for p in "" apparel ecu mods approve desk sprockets studio; do
    curl -s -o /dev/null -w "$p %{http_code}\n" "https://${SITE_HOST}/$p"
  done
  ```
- **A8** — After the live purchase, the order row has `payment_status='paid'`,
  a non-null `paid_at` and a non-null `stripe_session_id`; `kit-download`
  returns the SVG; the same call with a wrong token returns 404.
- **A9** — `/privacy` and `/terms` are unreachable until a human has filled
  §6. Reaching them earlier is a failure, not progress.

Standing invariants — all three must always return zero rows:

```sql
select id from crf_orders
 where payment_status='paid' and stripe_session_id is null;

select id from crf_apparel_orders
 where artwork_status='approved' and artwork_reviewed_at is null;

select o.id from crf_orders o
  left join crf_order_files f on f.order_id = o.id
 where o.payment_status='paid' and f.order_id is null
   and o.paid_at > now() - interval '24 months';  -- files are deleted after that
```

---

## 9. Connector mapping

If you are driving this through tool connectors rather than a shell:

| Step | Connector | Operation |
|---|---|---|
| 1 | Supabase | create project; read publishable key |
| 2–3, 6 | Supabase | apply migration / execute SQL |
| 4 | Supabase | deploy edge function ×7 |
| 5 | Stripe | create payment link; create webhook endpoint |
| 7 | GitHub → Vercel | push to `main`; Vercel deploys |
| 8 | Stripe + Supabase | read checkout session; query order row |
| 9 | — | human. Do not automate |

Supabase's `apply_migration` is for DDL; `execute_sql` for the config insert and
for assertions.

---

## 10. Constraints that must survive any future change

If a later change breaks one of these, the change is wrong.

1. The browser holds `INSERT` on `crf_ecu_leads` and nothing else. No `SELECT` grant to `anon`,
   ever, on any `crf_` table.
2. `payment_status` is written by `stripe-webhook` alone, and only after
   signature verification.
3. Every customer-facing read is keyed on a `(id, token)` pair, and a wrong
   token is indistinguishable from a wrong id.
4. The webhook secret lives in `crf_config` and nowhere else.
5. `crf_config` has RLS on and no policies.
6. Approval is one-way once granted.
7. Schema changes are additive. Ship code before schema narrowing, never
   together.
8. The ECU template never offers an injector that reduces flow while presenting
   itself as an upgrade — and any injector selection must actually rescale the
   fuel map, or must not exist. A map sized for one injector on hardware that
   flows less is a lean condition at wide-open throttle.
9. Anything the system emails goes to an address read from the order row, and
   any link inside it is built from configured values. Never from the request.

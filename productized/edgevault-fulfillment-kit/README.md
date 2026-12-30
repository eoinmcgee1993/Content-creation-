# EdgeVault

**A zero-backend Stripe + Supabase kit for selling a digital product, or
gating any per-order state, without a server you have to run.**

No Express app. No Next.js API routes. No cron job polling for payments. No
framework, no bundler, no build step on the client. Seven Supabase Edge
Functions and one migration do all of the trusted work; your page does none
of it.

Extracted from a deployed system wired to a live-mode Stripe payment link —
not a tutorial project.

---

## The one rule everything else follows

**The browser can ask, and can do nothing else.**

It has no access to any table this kit owns: no `SELECT`, no `INSERT`, no
`UPDATE`. Your page doesn't even need a Supabase key. It asks a function to
create an order, and that function checks the request and limits how many one
address can send. It cannot read the queue, cannot mark itself paid, cannot
approve someone else's artwork. The tables are closed twice — no Postgres
grant, and row-level security with no policy — so a single misconfiguration
doesn't undo it.

```
  Browser (static HTML, any framework or none)
      │
      │  calls functions only — no grant on any table
      ▼
  Edge Functions (Deno, service-role key, verify_jwt = false)
      │
      ├── create-kit-order ← browser. Checks the request, limits orders per
      │                       address, saves the order and its file.
      ├── stripe-webhook   ← Stripe. HMAC-verified. The only thing that can
      │                       ever set an order to "paid."
      ├── kit-download     ← browser. (order_id, token). Paid orders only.
      ├── apparel-approval ← browser. (order_id, token). One-way approval
      │                       state machine; never touches payment state.
      ├── create-apparel-order ← browser. Server-owned pricing + row creation.
      ├── apparel-notify   ← create-apparel-order only. Idempotent email.
      └── admin-orders     ← operator. Shared-secret read view, no tokens
                              in the response.
      │
      ▼
  Supabase Postgres
      RLS on, no policies, no browser grants. A BEFORE INSERT trigger forces
      payment/approval fields back to unpaid/pending on every row, so an insert
      can't declare itself "paid" or "approved"

  Payment happens on a Stripe Payment Link carrying client_reference_id =
  your order id, which is how stripe-webhook finds the order.
```

## What's included

```
supabase/
  migrations/
    0001_schema.sql                 tables, indexes, BEFORE INSERT triggers, RLS, grants
  functions/
    create-kit-order/index.ts       checks and rate-limits an order, stores its file
    stripe-webhook/index.ts         HMAC-SHA256 verified, constant-time compare,
                                     300s replay window, 500-on-failure so Stripe retries,
                                     handles payments that settle days later
    kit-download/index.ts           token-gated file release, paid orders only
    apparel-approval/index.ts       token-gated, one-way approval state machine
    create-apparel-order/index.ts   server-owned order creation + pricing
    apparel-notify/index.ts         idempotent transactional email dispatch
    admin-orders/index.ts           SHA-256 shared-secret operator read view
client-pattern/
  order-form.html                   reference static page: order creation
                                     + Stripe Payment Link handoff
  download.html                     reference static page: token-gated download
```

The Edge Functions are the product. The HTML is a working *pattern* to build
your own page against — plain HTML/CSS/JS, no framework — not a themed
storefront. Swap it for React, Vue, or your existing site; the functions
don't care what called them.

## Security properties, by mechanism (not by claim)

| Property | How it's actually enforced |
|---|---|
| A visitor can create an order only through your checks | `create-kit-order` and `create-apparel-order` insert with the service-role key; `anon` has no grant and no policy on any table |
| One address can't fill your database | Both functions count orders per hashed address per hour and answer 429 past the limit |
| A visitor cannot read any order back | No `SELECT` grant to `anon`; no policy exists |
| A visitor cannot mark their own order paid | No `UPDATE` grant, **and** a `BEFORE INSERT` trigger overwrites the payment columns on every insert regardless of what the client sent |
| Only Stripe can mark an order paid | `stripe-webhook` verifies `Stripe-Signature` as HMAC-SHA256 over `${timestamp}.${rawBody}`, compares in constant time, rejects anything older than 300 seconds |
| A payment for something else can't unlock this order | `stripe-webhook` accepts only sessions from the Payment Link named in the config table |
| Only the buyer can download their file | `kit-download` requires the `(order_id, token)` pair **and** `payment_status = 'paid'` |
| An attacker can't tell a wrong order id from a wrong token | Both return an identical 404 — distinguishing them turns the endpoint into an order-id oracle |
| The webhook signing secret never leaks into your repo or env | Stored in one config table with RLS on, zero policies, all grants revoked — readable only by a service-role client inside a function |
| Only the operator can read the order queue | `admin-orders` compares a shared key by SHA-256 digest; an unset key means **no access**, not open access |

Two enforcement layers (grant + RLS) exist for the same rules on purpose:
either one alone is sufficient, and the second is there for the day the first
gets edited by mistake.

## What this kit is good for

Anything shaped like "pay, then unlock a gated action" with no user accounts:
a paid digital download, a print-ready file release, a license-key handoff, a
paid template/dataset unlock, a quote-then-approve-then-invoice flow for
custom work. It is **not** a subscriptions/billing-portal kit and it does not
include user auth — orders are found by a token in a link, not a login.

## What you still have to do

This is honest, not a hedge: three things are on you before this is "yours."

1. **Rename the `{{PREFIX}}` placeholder.** The source this was extracted
   from used a domain-specific table prefix throughout. This package uses `{{PREFIX}}_orders`,
   `{{PREFIX}}_order_files`, `{{PREFIX}}_config` etc. as the placeholder; do
   one project-wide find-and-replace to your own short prefix (`shop`,
   `kit`, whatever) before your first deploy. Ten minutes, covered in
   `SETUP.md`.
2. **Decide what "paid" unlocks.** `kit-download` ships as a working example
   (SVG file release). Swap the table/column names and the response body for
   whatever you're actually delivering — a signed download URL, a license
   key, a webhook to your fulfillment system. The gating pattern (token +
   `payment_status = 'paid'`) is the part that doesn't change.
3. **Build the approval page, if you sell made-to-order work.** The functions
   behind it are here; the page your customer approves on is not.

Full walkthrough: see `SETUP.md`.

## License

Personal and commercial use. Use it in as many of your own or client projects
as you like. You may not resell, sublicense, or redistribute the source code
itself — in whole or in part — as a competing template or boilerplate
product. No attribution required in what you ship. No warranty: you are
responsible for your own Stripe and Supabase configuration, compliance, and
operation. *(Confirm this against your own terms of sale before publishing —
this is a starting license, not legal advice.)*

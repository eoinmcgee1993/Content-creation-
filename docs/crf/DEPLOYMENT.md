# Deployment plan

Written 1 Sep 2026. Companion to `SYSTEM.md` (what exists) and `BLUEPRINT.md`
(how to rebuild it).

This is the plan from here to a site that can take money from a stranger
without anyone watching it. It is ordered so that the things that would force
rework if done late come first.

---

## 0. Where it stands today

| Piece | State |
|---|---|
| `/` graphics kit builder | Live, 200 |
| `/apparel` racewear builder | Live, 200 |
| `/ecu` ECU template builder | Live, 200 |
| `/mods` modifications guide | Live, 200 |
| `/approve` artwork approval | Live, 200 |
| `privacy.html`, `terms.html` | Drafts moved to `docs/crf/legal-drafts/`, outside any publish root |
| Database | 4 tables, RLS on, grants narrowed, triggers in place |
| Edge Functions | Six CRF functions defined; live activation requires Supabase deployment |
| Payments — kit | Stripe Payment Link live, webhook verified |
| Payments — racewear | Manual invoice. No card path |
| `/desk` order desk | Live, 200 |
| Approval email | Built; inert until three `crf_config` rows exist and function is deployed |
| Hosting | **Vercel.** Netlify is gone and `crf-garage.netlify.app` answers 404 everywhere |
| CI deploy | Automatic on push to `main` of `eoinmcgee1993/crf-builder` |
| Domain | Not purchased |
| Trading name | StreetSweeperCustoms — set in `docs/crf/legal-drafts/legal-details.js`. Still to be matched by the Stripe merchant name, or a buyer's card statement will not name the seller their terms do. |

Everything on that list works. The plan below is about the things around it.

---

## Phase 1 — Decide the name (blocks almost everything)

**Why first.** The name is on every page, in the Stripe account, in the domain,
in the terms, and in the email address the privacy policy has to name. Deciding
it late means redoing all of that. Deciding it now costs one afternoon.

**The constraint worth stating plainly.** "CRF" is Honda's model designation.
Using it as a trading name is not the same as using it descriptively ("graphics
kits for the Honda CRF250L"), which is normal and defensible. A trading name,
a domain and a Stripe merchant name built on it are exposure — and the cost is
not a lawsuit, it is being told to stop after you have spent money on the name.

**Done when:** a name is chosen, the domain is bought, and the Stripe account's
public-facing name matches it.

**Blocked on:** you. Nothing else in this plan can be automated past it.

---

## Phase 2 — Publish the legal pages

Two pages are written and tested. They are held back by four facts, which live
in `crf-builder/legal-details.js`:

```js
entity   // the name you actually trade as
address  // a service address — see below
email    // the contact address in the privacy policy
law      // the governing law of the terms
```

`legal-details.js` renders any blank in red and shows a banner across the page,
so a half-filled version cannot be published by accident.

**On the address.** An online-only business still needs one. Under both PDPA and
GDPR a privacy policy names a data controller, and a controller with no address
is not a controller anyone can complain to. It does not have to be premises —
a registered agent, an accountant's address, or a virtual office is normal and
sufficient.

**Steps**

1. Fill the four values in `legal-details.js`.
2. Confirm no banner and no red text on either page.
3. Add both to the deploy bundle and link them in the footer of all five pages.
4. Deploy. Verify `/privacy` and `/terms` return 200.

**Done when:** both pages are reachable from every page and neither shows a
placeholder.

---

## Phase 3 — Hosting (done, recorded here because the old plan is gone)

The site moved from Netlify to Vercel. Netlify is not paused, it is gone:
`crf-garage.netlify.app` returns 404 on every route, which is what finally took
the placeholder privacy policy off the internet.

Live at `https://crf-eoins-projects-99ff5888.vercel.app`, deploying
automatically on push to `main` of `eoinmcgee1993/crf-builder`. The storefront
is plain HTML in `public/`; `next.config.mjs` carries `beforeFiles` rewrites so
`/`, `/apparel`, `/ecu`, `/mods`, `/approve` and `/desk` keep the URLs they
already had. The `/` rewrite is what stops `app/page.tsx` taking the home page.

**The legal drafts are the reason the old "deploy an explicit file list" rule
existed.** That rule is now enforced by where the files live rather than by
remembering: `privacy.html`, `terms.html` and `legal-details.js` are in
`docs/crf/legal-drafts/` in this repository, outside any publish root, so no
host can serve them by accident. Phase 2 moves them into `public/`, and that
move is the deliberate act that publishes them.

**Still unshipped, and deliberately so:** `supabase/functions/create-apparel-order`
and `supabase/migrations/003_crf_racewear_order_security.sql`. The racewear page
was reverted to writing through PostgREST because it was calling a function that
had never been deployed, which would have failed every order. The migration
removes `anon` insert on `crf_apparel_orders`, so applying it without shipping
the page and the function in the same change breaks ordering. They go out as one
unit or not at all.

## Phase 4 — Close the racewear promise

The racewear page says *"We check your artwork at print size and email you to
approve it."* Nothing sends that email. Right now that sentence is true only
because a human is watching the table.

This is the one gap that will produce a complaint rather than a bug report, so
it is the highest-value automation left.

**Minimum version — one approval email, triggered from the database:**

1. **To the customer email stored on the order:** the approval link and order
   summary. The destination is read from the authenticated order row, never
   from the request.

**How.** A new Edge Function (`apparel-notify`), called from the browser
immediately after the order insert, sending through an email provider. It needs
no new privileges — it is a send, not a read — but it should take the same
`(order_id, approval_token)` pair so it cannot be used to mail arbitrary
addresses.

Add the provider's API key to `crf_config` alongside the Stripe secret rather
than to a function environment variable: one place to rotate, nothing in the
repository.

**Optional, same phase:** a third mail to the operator when the customer
approves, fired from `apparel-approval` on the state transition.

**Done when:** placing a racewear order notifies the customer and leaves a
durable approval link on screen without anyone doing anything.

---

## Phase 5 — Operator view

Orders are currently read by running SQL. That is workable and honest at low
volume; it stops being workable at the point where you would rather not open a
SQL console on a phone.

The testing panel that used to list orders was removed before launch, correctly:
it read the orders table from the browser, and the whole security model rests on
the browser not being able to do that.

**The shape that does not reintroduce the hole:** an operator page served at an
unguessable path, calling a new `admin-orders` Edge Function that requires a
shared secret held in `crf_config`. Service-role reads happen inside the
function, never in the page. Do not give `anon` a `SELECT` grant to make an
operator view easier — that is the exact regression this design exists to
prevent.

**Done when:** you can see pending, paid and approval-waiting orders on a phone.

---

## Phase 6 — Pre-launch cleanup

Small, all mechanical, all safe to batch:

- Delete the test order `CRF-MT39C8P7` from `crf_orders`.
- Remove the unreachable physical-fulfilment confirmation branch in
  `index.html`.
- Drop the duplicate CHECK constraint on `crf_apparel_orders`
  (`crf_apparel_artwork_status_chk` and `crf_apparel_orders_artwork_status_check`
  are identical; keep one).
- Re-run the live check (below) and confirm every page still returns 200.

---

## Phase 7 — Launch

Checked against the live Stripe account on 2 Sep. Two of the five steps were
already done, one is now known to be a different problem than it looked, and
the remaining two are yours.

### Already true — there is no test-to-live switch to make

An earlier version of this plan told you to move Stripe from test to live and
create a live webhook endpoint. **That work is done.** The account is in live
mode and has been all along:

| | |
|---|---|
| Payment link | live, active, `$39.00 USD` |
| Product | *CRF250L Custom Graphics Kit — Digital File* |
| Webhook endpoint | live, **enabled**, pointing at the `stripe-webhook` function |
| Subscribed events | `checkout.session.completed`, and only that |

So the failure this plan warned about — a test-mode signing secret left behind
a live-mode switch — cannot happen, because there is no switch. **Do not
rotate `crf_config.stripe_webhook_secret` as a launch ritual.** The secret in
the database is the one that endpoint was created with; replacing it without
cause would break a path that is currently correct.

### The real blocker nobody had written down

The Stripe account is **Clearmark**.

A customer buying a graphics kit sees *Clearmark* on the checkout page and
*Clearmark* on their card statement. They will not recognise it. Unrecognised
statement descriptors are one of the most reliable causes of chargebacks, and
a chargeback on a $39 digital file costs more than the sale.

This is the naming decision in Phase 1 arriving with a bill attached. It needs
either a Stripe account in the trading name, or at minimum a statement
descriptor that matches whatever the site is called.

### Nobody has ever completed a purchase

One checkout session exists against the kit link, from 8 Aug. It expired
unpaid. **The payment path has never run end to end with real money** — which
is exactly why the step below is not optional.

### What is left

1. **Point the domain at Vercel.** Confirm HTTPS on both apex and `www`.
   Blocked on Phase 1.
2. **Fix the merchant identity**, per above. Blocked on Phase 1.
3. **Run one real purchase with a real card**, for a small amount: design →
   order → pay → webhook → download. Refund it afterwards. This needs a human
   with a card; it cannot be automated, and it is the only test that exercises
   the layers in sequence.
4. **Verify the row:** `payment_status='paid'`, `paid_at` set,
   `stripe_session_id` populated.
5. **Confirm the file that downloads is the design that was ordered.**

Step 3 is also the only proof that the stored signing secret matches the
endpoint. Every other layer has been tested on its own; a signature can only
be verified by a real signed delivery.

---

## Phase 8 — After launch

Not a phase so much as a standing list, roughly in the order it will start to
matter:

- **Watch for paid orders with no download.** A `paid` row whose customer never
  successfully called `kit-download` means either they closed the tab or
  something failed. Either way it is a person who paid and got nothing.
- **Watch Edge Function logs for signature failures.** A burst of them means
  the signing secret drifted from Stripe. A steady trickle is the internet.
- **The 3D preview** (brief written, not commissioned) is the biggest
  differentiator left and the biggest single cost.
- **Card payment for racewear**, once the manual quote flow has proved the
  pricing.

---

## Verification

Run after every deploy. Five pages, all 200:

```bash
for p in "" apparel ecu mods approve; do
  printf '%-10s %s\n' "/$p" \
    "$(curl -s -o /dev/null -w '%{http_code}' "https://$SITE_HOST/$p")"
done
```

After Phase 2, add `privacy` and `terms` to that list.

Database invariants — all three must return zero rows:

```sql
-- nothing paid without Stripe having said so
select id from crf_orders where payment_status = 'paid' and stripe_session_id is null;

-- nothing approved without a recorded review time
select id from crf_apparel_orders where artwork_status = 'approved' and artwork_reviewed_at is null;

-- no paid order missing its file, within the retention window
--
-- Scoped to 24 months on purpose. The privacy policy promises uploaded
-- artwork and finished files are deleted 24 months after delivery, while
-- the order row survives 5 years because Thai accounting law requires it.
-- Unscoped, this check reports every order aged 24-60 months as broken
-- for honouring the policy.
select o.id from crf_orders o left join crf_order_files f on f.order_id = o.id
where o.payment_status = 'paid' and f.order_id is null
  and o.paid_at > now() - interval '24 months';
```

Grants — `anon` must hold `INSERT` and nothing else, on exactly the two order
tables and never on `crf_config`:

```sql
select table_name, privilege_type from information_schema.role_table_grants
where table_schema = 'public' and grantee = 'anon' and table_name like 'crf%';
```

---

## Rollback

**Site.** Vercel → the project → Deployments → the last good one →
**Promote to Production**. Seconds, no rebuild. The site deploys on push to
`main`, so also revert the commit, or the next push re-promotes the bad build
over the one you just restored.

**Database.** Migrations are forward-only; there is no down-migration. Every
change so far has been additive — new columns, tightened grants — so rolling
the site back never requires rolling the database back. Keep it that way: if a
future change must drop or narrow a column, ship it as two deploys, the code
first and the schema change after it has been live long enough to be sure.

**Stripe.** Payment Links can be deactivated in the dashboard without a deploy.
That is the fastest way to stop taking money if something is wrong.

---

## What is blocked on you, in one list

1. The trading name.
2. The domain, once the name exists.
3. Entity, address, contact email and governing law for the legal pages.
4. Access to the Vercel project (the deploy is automatic on push; no
   deploy token is needed to roll back from the dashboard).
5. Whether to commission the 3D model, and at what budget.
6. The measured front-fender width, if the model is commissioned.

Phases 4, 5 and 6 need none of the above and can proceed in parallel.

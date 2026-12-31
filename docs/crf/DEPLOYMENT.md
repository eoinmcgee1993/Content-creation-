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
| `/studio` decal studio | Live, 200 |
| `/sprockets` gearing calculator | Live, 200 |
| `privacy.html`, `terms.html` | Drafts moved to `docs/crf/legal-drafts/`, outside any publish root |
| Database | 6 tables, RLS on, triggers in place. Every one now has its migration in `supabase/migrations/`. All of them are applied |
| Edge Functions | Eight CRF functions live |
| Payments — kit | Stripe Payment Link live, webhook verified |
| Payments — racewear | Card payment is built and stays hidden until `stripe_secret_key` is saved in `crf_config`; until then, ask for payment by email. Not yet tried against the real Stripe. Delivery is added to the total: one price for Thailand, one for overseas |
| `/desk` order desk | Live, 200 |
| Approval email | Built; sends nothing until three `crf_config` rows exist |
| Hosting | **Vercel.** Netlify is gone and `crf-garage.netlify.app` answers 404 everywhere |
| CI deploy | Automatic on push to `main` of `eoinmcgee1993/crf-builder` |
| Domain | Not purchased |
| Trading name | The site says StreetSweeperCustoms. The Stripe account still says Clearmark |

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

Two pages are written and tested. They depend on four facts, which live
in `docs/crf/legal-drafts/legal-details.js`, and all four are filled in:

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

1. Confirm the four values, including that you are happy for the address and
   email to be public.
2. Make the Stripe merchant name match the entity, or say in the terms that
   payments show as Clearmark.
3. Copy the three files into `public/` of `eoinmcgee1993/crf-builder`, add both
   pages to `STATIC_PAGES` in `next.config.mjs`, and link them in every footer.
4. Push. Verify `/privacy` and `/terms` return 200 with no banner or red text.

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
`/`, `/apparel`, `/ecu`, `/mods`, `/approve`, `/desk`, `/sprockets` and `/studio`
work without `.html`. The `/` rewrite is what stops `app/page.tsx` taking the home page.

**The legal drafts are the reason the old "deploy an explicit file list" rule
existed.** That rule is now enforced by where the files live rather than by
remembering: `privacy.html`, `terms.html` and `legal-details.js` are in
`docs/crf/legal-drafts/` in this repository, outside any publish root, so no
host can serve them by accident. Phase 2 moves them into `public/`, and that
move is the deliberate act that publishes them.

**The racewear order path was closed to the browser on 29 December 2026.**
`20261229180224_crf_racewear_order_security.sql` is applied and the internal-only
`apparel-notify` is deployed. Checked on the live project the same day: a direct
insert and a call to `apparel-notify` with the publishable key are both refused
with 401, an order sent with its own price and `paid` was saved at the list price
and unpaid, and approval still worked. The test order was deleted.

**The kit order path was closed the same day** by
`20261229230512_crf_kit_order_security.sql`. Checked on the live project: direct
inserts into `crf_orders` and `crf_order_files` are refused with 401, and an
order from `/studio` through the kit builder still reached the Stripe link. The
download refused it before payment (402) and refused a wrong token (404). No
card was charged and the test orders were deleted.

## Migrations

`supabase/migrations/` now recreates the CRF schema from empty. The files for
August and September 2026 were recovered on 28 December from the migration
history in Supabase, where they had been applied without being committed. Replayed
in order, they produce the same columns, constraints, indexes, policies, grants
and triggers as the live database.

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

## Phase 6 — Pre-launch cleanup (done)

The test order is deleted, the duplicate CHECK constraint is dropped, and the
unreachable physical-fulfilment branch is gone from the kit builder.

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

1. **Add the domain to the Vercel project `crf`.** Confirm HTTPS on both apex and `www`.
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
- **Card payment for racewear**, once the manual quote flow has proved the
  pricing.

---

## Verification

Run after every deploy. Eight pages, all 200:

```bash
for p in "" apparel ecu mods approve desk sprockets studio; do
  printf '%-10s %s\n' "/$p" \
    "$(curl -s -o /dev/null -w '%{http_code}' "https://$SITE_HOST/$p")"
done
```

After Phase 2, add `privacy` and `terms` to that list.

Database invariants — all three must return zero rows:

```sql
-- nothing paid without Stripe having said so
select id from crf_orders where payment_status = 'paid' and stripe_session_id is null
union all
select id from crf_apparel_orders where payment_status = 'paid' and stripe_session_id is null;

-- nothing approved without a recorded review time
select id from crf_apparel_orders where artwork_status = 'approved' and artwork_reviewed_at is null;

-- no paid order missing its file. The privacy policy deletes files 24 months
-- after payment, so an older order without one is correct.
select o.id from crf_orders o left join crf_order_files f on f.order_id = o.id
where o.payment_status = 'paid' and f.order_id is null
  and o.paid_at > now() - interval '24 months';
```

Grants — `anon` must hold `INSERT` on `crf_ecu_leads` and nothing else. The query
must return that one row:

```sql
select table_name, privilege_type from information_schema.role_table_grants
where table_schema = 'public' and grantee = 'anon' and table_name like 'crf%';
```

---

## Rollback

**Site.** Vercel → project `crf` → Deployments → the last good one → **Instant
Rollback**. Seconds, no rebuild. New pushes to `main` do not go live again until
you undo it.

**Edge Functions.** Redeploy the previous source from git history. Merging or
reverting here does not deploy anything by itself.

**Database.** Migrations are forward-only; there is no down-migration. Every
change so far has been additive — new columns, tightened grants — so rolling
the site back never requires rolling the database back. Keep it that way: if a
future change must drop or narrow a column, ship it as two deploys, the code
first and the schema change after it has been live long enough to be sure.

**Stripe.** Payment Links can be deactivated in the dashboard without a deploy.
That is the fastest way to stop taking money if something is wrong. For
racewear, delete the `stripe_secret_key` row from `crf_config`: the Pay button
disappears at once. Card pages already open still work for up to 24 hours.

---

## What is blocked on you, in one list

1. The Stripe merchant name: buyers see Clearmark.
2. The domain, then a verified sending address for the approval email.
3. Whether to publish the legal pages with the address and email they contain.
4. One real card purchase and refund (Phase 7, step 3).
5. The Stripe key that switches on racewear card payments: a restricted live key
   with only **Checkout Sessions: Write**, saved in `crf_config` as
   `stripe_secret_key`.

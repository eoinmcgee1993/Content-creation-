# Legal drafts — not deployed

`privacy.html`, `terms.html` and `legal-details.js` live here, outside
`crf-builder/`, and that location is the point. They used to sit next to the
pages that ship, and they reached production twice that way: the old Netlify
site publicly served a policy
naming the data controller as `[LEGAL ENTITY NAME]` at `[REGISTERED ADDRESS]`,
with the developer note "Before publishing: replace ..." visible on the page.

An ignore file would have prevented that. So would a careful deploy. Both had
to be remembered every time, by whoever was deploying, on every host. Being
outside the publish root does not.

## The four facts

All four are now set in `legal-details.js`:

1. legal entity — Eoin McGee trading as StreetSweeperCustoms
2. address — a Pattaya service address
3. contact email
4. governing law — Thailand

**Do not invent any of them, and do not change one without being told the new
value.** `legal-details.js` renders a blank in red with a banner across the
page, so a half-finished draft stays loud rather than plausible.

Two things still gate publication, and neither is a blank to fill:

- **The Stripe merchant name must match the entity above.** It does not yet.
  A buyer whose card statement names something other than the seller their
  terms name is the chargeback case `legal-details.js` exists to prevent.
- **The contact email is a personal Gmail address.** That is a legitimate
  choice for a sole trader and it is published as-is, but it goes on a public
  document the moment these pages ship. Swap it for an address on the trading
  domain if you would rather not have it there.

The pages take the seller's identity from `legal-details.js`. With the script
blocked, a reader sees `NOT SET` instead of a name, which is the failure this
folder exists because of. So publishing includes writing the real values into the
HTML. They are not written in here because this repository is public and
`legal-details.js` already holds more personal detail than it should.

## Publishing them

1. Check the factual claims still match the system, especially the "who processes
   your data" tables: hosting is Vercel, orders and ECU emails are in Supabase.
2. Copy all three files into `public/` of the `eoinmcgee1993/crf-builder`
   repository and add `privacy` and `terms` to `STATIC_PAGES` in its
   `next.config.mjs`. Not into `crf-builder/` here, which is not what is served.
3. In those copies, replace each `[… NOT SET]` with the value from
   `legal-details.js`, so the pages name the seller without JavaScript.
4. Link them from the page footers.
5. Push to `main`, and confirm `/privacy` and `/terms` answer 200 with no red
   blanks.

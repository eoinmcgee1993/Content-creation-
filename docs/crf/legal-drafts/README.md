# Legal drafts — not deployed

`privacy.html`, `terms.html` and `legal-details.js` live here, outside
`crf-builder/`, and that location is the point. They used to sit next to the
pages that ship, and they reached production twice that way: at the time of
writing `https://crf-garage.netlify.app/privacy` was publicly serving a policy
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

The pages no longer depend on JavaScript for identity: the real values are the
HTML's own content and the script overwrites them with the same values. With
the script blocked, 404ing, or JS off, the page still names its controller —
which is the failure this folder exists because of.

## Publishing them, when those four facts exist

1. Fill the placeholders in both documents.
2. Check the factual claims still match the system. Both were written against
   Netlify Forms and Netlify hosting; if the site has moved host, or the ECU
   email capture has moved to Supabase, the "who processes your data" tables
   are wrong and must be corrected before publishing.
3. Move all three files into `crf-builder/`.
4. Link them from the page footers.
5. Deploy, and confirm `/privacy` and `/terms` answer 200 with no red blanks.

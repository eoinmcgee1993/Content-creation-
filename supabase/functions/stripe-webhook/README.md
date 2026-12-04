# stripe-webhook

Marks a CRF Garage graphics-kit order paid only after a verified live Stripe Checkout event.

Live endpoint: `https://ohcclvcjdbftlnyrrzvt.supabase.co/functions/v1/stripe-webhook`

## Authentication

- Supabase JWT verification is disabled because Stripe sends a `Stripe-Signature`, not a Supabase JWT.
- The function verifies the HMAC-SHA256 signature over the exact raw request body.
- Signatures older than five minutes are rejected.
- The signing secret is read from `public.crf_config` under `stripe_webhook_secret`. Never rotate it unless the Stripe endpoint secret is rotated at the same time.

## Payment binding

A valid signature alone is not enough. The function also requires all of the following:

- live-mode event and live-mode Checkout Session
- `checkout.session.completed`
- `mode = payment`
- Payment Link ID: `plink_1U1cIIF1FdEsYK5EPUNduuUz`
- exact total: `3900` USD cents
- currency: `usd`
- `payment_status = paid`
- `client_reference_id` matching the CRF order ID format
- an existing digital order whose status is still `unpaid`

The live Payment Link currently contains one fixed line item, `price_1U1cERF1FdEsYK5ExfyjPQ1q`, for $39.00 USD. The Payment Link ID and exact amount are checked in the webhook. If the link or price changes, update the function and redeploy before taking payments.

Other active Payment Links on the shared Stripe account are ignored. Duplicate deliveries for the same paid session are idempotent. A second session cannot overwrite a previously paid order.

## Behaviour

| Event | Result |
|---|---|
| Invalid signature or stale timestamp | 400, nothing written |
| Event type other than `checkout.session.completed` | 200, ignored |
| Different Payment Link, amount, currency or mode | 200, ignored |
| No matching digital order | 200, ignored |
| Verified $39 USD CRF payment | matching order marked paid |
| Database failure | 500, so Stripe retries |

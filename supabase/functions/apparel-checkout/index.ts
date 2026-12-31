import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

// Opens a Stripe card page for one approved racewear order.
//
// Every racewear total is different, so the kit's fixed-price Payment Link does
// not fit. The amount comes from the order row, never from the request.
//
// verify_jwt is disabled because the customer arrives from their approval link.
// Authentication is the same (order_id, approval_token) pair apparel-approval
// uses. This function records which Stripe session belongs to the order; only
// stripe-webhook can mark it paid.

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type",
  "Access-Control-Allow-Methods": "POST,OPTIONS",
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSIONS = "https://api.stripe.com/v1/checkout/sessions";
// Fixed, not the account's default: Stripe renames parameters between versions.
const STRIPE_VERSION = "2026-12-16.endive";
// Used until site_base_url is set in crf_config. Never taken from the request.
const DEFAULT_SITE = "https://crf-eoins-projects-99ff5888.vercel.app";

function json(body: unknown, status: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

async function stripe(key: string, url: string, form?: Record<string, string>): Promise<any> {
  const res = await fetch(url, {
    method: form ? "POST" : "GET",
    headers: { Authorization: `Bearer ${key}`, "Stripe-Version": STRIPE_VERSION },
    body: form && new URLSearchParams(form),
    signal: AbortSignal.timeout(10_000),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`${res.status} ${data?.error?.message ?? "no message"}`);
  return data;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  const orderId = typeof body?.order_id === "string" ? body.order_id.trim() : "";
  const token = typeof body?.token === "string" ? body.token.trim() : "";
  if (!orderId || !UUID_RE.test(token)) {
    return json({ error: "order_id and a valid token are required" }, 400);
  }

  const { data: order, error: readErr } = await supabase
    .from("crf_apparel_orders")
    .select(
      "id, garment, customer_email, unit_count, unit_price_cents, delivery_cents, total_cents, currency, artwork_status, payment_status, stripe_session_id",
    )
    .eq("id", orderId)
    .eq("approval_token", token)
    .maybeSingle();
  if (readErr) {
    console.error("order lookup failed", readErr.message);
    return json({ error: "Lookup failed" }, 500);
  }
  if (!order) return json({ error: "No such order" }, 404);
  if (order.artwork_status !== "approved") return json({ error: "Approve the order before paying." }, 409);
  if (order.payment_status !== "unpaid") return json({ error: "This order has already been paid." }, 409);

  const { data: rows, error: cfgErr } = await supabase
    .from("crf_config")
    .select("key, value")
    .in("key", ["stripe_secret_key", "site_base_url"]);
  if (cfgErr) {
    console.error("config read failed", cfgErr.message);
    return json({ error: "Configuration unavailable" }, 500);
  }
  const cfg = Object.fromEntries((rows ?? []).map((r) => [r.key, r.value.trim()]));
  const key = cfg.stripe_secret_key;
  if (!key) return json({ error: "Card payment is not available yet." }, 503);

  try {
    // One live session per order. Handing out a second while the first is open
    // would let the same order be paid twice.
    if (order.stripe_session_id) {
      const current = await stripe(key, `${SESSIONS}/${encodeURIComponent(order.stripe_session_id)}`);
      if (current.status === "open") return json({ url: current.url }, 200);
      if (current.status === "complete") {
        return json({ error: "We are already confirming your payment. Reload this page in a minute." }, 409);
      }
    }

    const page = `${(cfg.site_base_url || DEFAULT_SITE).replace(/\/+$/, "")}/approve?order=${
      encodeURIComponent(order.id)
    }&token=${encodeURIComponent(token)}`;
    const money = (cents: number) => `${order.currency} ${(cents / 100).toLocaleString("en-US")}`;
    const session = await stripe(key, SESSIONS, {
      mode: "payment",
      "allowed_payment_method_types[0]": "card",
      client_reference_id: order.id,
      customer_email: order.customer_email,
      "line_items[0][quantity]": "1",
      "line_items[0][price_data][currency]": order.currency.toLowerCase(),
      "line_items[0][price_data][unit_amount]": String(order.total_cents),
      "line_items[0][price_data][product_data][name]": `${order.unit_count} × ${order.garment}`,
      "line_items[0][price_data][product_data][description]": `${money(order.unit_price_cents)} each, plus ${
        money(order.delivery_cents)
      } delivery. Order ${order.id}`,
      "payment_intent_data[description]": `Racewear order ${order.id}`,
      success_url: `${page}&paid=1`,
      cancel_url: page,
    });

    // Save it before handing it out: stripe-webhook accepts only the session on
    // the row. If another tab saved one first, this one is dropped unused.
    const update = supabase
      .from("crf_apparel_orders")
      .update({ stripe_session_id: session.id })
      .eq("id", order.id)
      .eq("payment_status", "unpaid");
    const { data: saved, error: saveErr } = await (order.stripe_session_id
      ? update.eq("stripe_session_id", order.stripe_session_id)
      : update.is("stripe_session_id", null)).select("id");
    if (saveErr) throw new Error(`could not save session: ${saveErr.message}`);
    if (!saved?.length) return json({ error: "The card page is already opening. Press Pay again." }, 409);

    return json({ url: session.url }, 200);
  } catch (err) {
    console.error("card page failed", order.id, err instanceof Error ? err.message : "unknown");
    return json({ error: "We could not open the card page. Try again in a minute." }, 502);
  }
});

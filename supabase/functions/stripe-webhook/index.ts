import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

// Stripe webhook receiver for CRF Garage. This endpoint accepts only the
// live $39 USD CRF graphics-kit Payment Link and the racewear card pages that
// apparel-checkout opens, not other products on the shared Stripe account.
// Signature verification is performed over the raw body.

const TOLERANCE_SECONDS = 300;
const CRF_PAYMENT_LINK_ID = "plink_1U1cIIF1FdEsYK5EPUNduuUz";
const CRF_AMOUNT_TOTAL = 3900;
const CRF_CURRENCY = "usd";
const ORDER_ID_RE = /^CRF-[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i;

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hmacHex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function verifyStripeSignature(
  rawBody: string,
  header: string | null,
  secret: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!header) return { ok: false, reason: "missing Stripe-Signature header" };
  let timestamp = "";
  const provided: string[] = [];
  for (const part of header.split(",")) {
    const [key, value] = part.split("=", 2).map((x) => x?.trim());
    if (key === "t") timestamp = value ?? "";
    else if (key === "v1" && value) provided.push(value);
  }
  if (!timestamp || provided.length === 0) return { ok: false, reason: "malformed Stripe-Signature header" };
  const age = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp));
  if (!Number.isFinite(age) || age > TOLERANCE_SECONDS) return { ok: false, reason: "timestamp outside tolerance" };
  const expected = await hmacHex(secret, `${timestamp}.${rawBody}`);
  if (!provided.some((value) => timingSafeEqual(value, expected))) return { ok: false, reason: "signature mismatch" };
  return { ok: true };
}

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

// apparel-checkout saves the session id on the order before it hands out the
// card page. A match therefore means we opened this session, for this order and
// amount. A kit link with a racewear id typed into it does not match.
async function racewearPaid(session: any, orderId: string) {
  if (session.livemode !== true || session.mode !== "payment" || session.payment_status !== "paid") {
    return response({ ignored: "not a completed live payment" });
  }
  const { data: order, error } = await supabase
    .from("crf_apparel_orders")
    .select("payment_status, stripe_session_id, total_cents, currency")
    .eq("id", orderId)
    .maybeSingle();
  if (error) {
    console.error("racewear order lookup failed", error.message);
    return new Response("Could not load order", { status: 500 });
  }
  if (
    !order || order.stripe_session_id !== session.id ||
    session.amount_total !== order.total_cents || session.currency !== order.currency.toLowerCase()
  ) {
    console.warn("racewear payment does not match its order", orderId, session.id);
    return response({ ignored: "payment does not match the racewear order" });
  }
  if (order.payment_status === "paid") return response({ order: orderId, marked_paid: true, idempotent: true });
  if (order.payment_status !== "unpaid") return response({ ignored: "order is not payable" });

  const { error: updErr } = await supabase
    .from("crf_apparel_orders")
    .update({
      payment_status: "paid",
      stripe_payment_intent: session.payment_intent ?? null,
      paid_at: new Date().toISOString(),
    })
    .eq("id", orderId)
    .eq("payment_status", "unpaid");
  if (updErr) {
    console.error("failed to mark racewear order paid", orderId, updErr.message);
    return new Response("Could not update order", { status: 500 });
  }
  return response({ order: orderId, marked_paid: true });
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const rawBody = await req.text();
  const { data: cfg, error: cfgErr } = await supabase
    .from("crf_config")
    .select("value")
    .eq("key", "stripe_webhook_secret")
    .maybeSingle();

  if (cfgErr || !cfg?.value) {
    console.error("webhook secret unavailable", cfgErr?.message ?? "missing config");
    return new Response("Webhook not configured", { status: 500 });
  }

  const verdict = await verifyStripeSignature(rawBody, req.headers.get("Stripe-Signature"), cfg.value);
  if (!verdict.ok) {
    console.warn("rejected webhook:", verdict.reason);
    return new Response("Signature verification failed", { status: 400 });
  }

  let event: any;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }

  if (event?.type !== "checkout.session.completed") return response({ ignored: event?.type ?? "unknown" });
  const session = event?.data?.object ?? {};
  const orderId = typeof session.client_reference_id === "string" ? session.client_reference_id : "";
  if (orderId.startsWith("CRFA-")) return await racewearPaid(session, orderId);

  // Bind the event to the one configured CRF product and its live price.
  if (
    event?.livemode !== true ||
    session?.livemode !== true ||
    session?.mode !== "payment" ||
    session?.payment_link !== CRF_PAYMENT_LINK_ID ||
    session?.amount_total !== CRF_AMOUNT_TOTAL ||
    session?.currency !== CRF_CURRENCY ||
    session?.payment_status !== "paid"
  ) {
    console.warn("ignored checkout session that does not match the CRF payment link", session?.id ?? "unknown");
    return response({ ignored: "payment does not match the CRF kit offer" });
  }

  if (!ORDER_ID_RE.test(orderId)) {
    console.warn("paid CRF payment link session with invalid order reference", session?.id ?? "unknown");
    return response({ ignored: "invalid order reference" });
  }

  const { data: order, error: orderErr } = await supabase
    .from("crf_orders")
    .select("id, fulfilment, payment_status, stripe_session_id")
    .eq("id", orderId)
    .maybeSingle();

  if (orderErr) {
    console.error("order lookup failed", orderErr.message);
    return new Response("Could not load order", { status: 500 });
  }
  if (!order || order.fulfilment !== "digital") {
    console.warn("paid session has no matching digital order", orderId);
    return response({ ignored: "no matching digital order" });
  }
  if (order.payment_status === "paid") {
    if (order.stripe_session_id === session.id) return response({ order: orderId, marked_paid: true, idempotent: true });
    console.warn("order already paid by a different session", orderId);
    return response({ ignored: "order already paid by another session" });
  }
  if (order.payment_status !== "unpaid") return response({ ignored: "order is not payable" });

  const { data: updated, error: updErr } = await supabase
    .from("crf_orders")
    .update({
      payment_status: "paid",
      stripe_session_id: session.id,
      stripe_payment_intent: session.payment_intent ?? null,
      paid_at: new Date().toISOString(),
    })
    .eq("id", orderId)
    .eq("fulfilment", "digital")
    .eq("payment_status", "unpaid")
    .select("id");

  if (updErr) {
    console.error("failed to mark order paid", orderId, updErr.message);
    return new Response("Could not update order", { status: 500 });
  }
  if (!updated?.length) {
    const { data: current, error: currentErr } = await supabase
      .from("crf_orders")
      .select("payment_status, stripe_session_id")
      .eq("id", orderId)
      .maybeSingle();
    if (currentErr) return new Response("Could not verify order state", { status: 500 });
    if (current?.payment_status === "paid" && current?.stripe_session_id === session.id) {
      return response({ order: orderId, marked_paid: true, idempotent: true });
    }
    return response({ ignored: "order state changed before payment update" });
  }

  return response({ order: orderId, marked_paid: true });
});

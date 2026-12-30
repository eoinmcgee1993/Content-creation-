import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

// Stripe webhook receiver. The only code that can mark an order paid.
//
// A valid signature proves the event came from your Stripe account. It does not
// prove the customer bought THIS product: every Payment Link on the account
// reports here, and anyone can add ?client_reference_id=<order id> to the
// cheapest one. So the session must also come from the Payment Link named in
// {{PREFIX}}_config as stripe_payment_link_id.

const TOLERANCE_SECONDS = 300;
// Cards settle at once, so `completed` arrives already paid. Bank debits and
// other slow methods send `completed` unpaid, then `async_payment_succeeded`
// days later. Miss the second one and the customer has paid for a file that
// never unlocks.
const PAYMENT_EVENTS = new Set(["checkout.session.completed", "checkout.session.async_payment_succeeded"]);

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

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const rawBody = await req.text();
  const { data: rows, error: cfgErr } = await supabase
    .from("{{PREFIX}}_config")
    .select("key, value")
    .in("key", ["stripe_webhook_secret", "stripe_payment_link_id"]);
  const cfg = Object.fromEntries((rows ?? []).map((r) => [r.key, r.value]));

  if (cfgErr || !cfg.stripe_webhook_secret || !cfg.stripe_payment_link_id) {
    console.error("webhook config unavailable", cfgErr?.message ?? "missing key");
    return new Response("Webhook not configured", { status: 500 });
  }

  const verdict = await verifyStripeSignature(rawBody, req.headers.get("Stripe-Signature"), cfg.stripe_webhook_secret);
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

  if (!PAYMENT_EVENTS.has(event?.type)) return response({ ignored: event?.type ?? "unknown" });
  const session = event?.data?.object ?? {};
  const orderId = typeof session.client_reference_id === "string" ? session.client_reference_id : "";

  if (session?.mode !== "payment" || session?.payment_link !== cfg.stripe_payment_link_id) {
    console.warn("ignored checkout session for another product", session?.id ?? "unknown");
    return response({ ignored: "payment does not match this product" });
  }
  if (session?.payment_status !== "paid") return response({ ignored: "payment has not settled yet" });

  if (!orderId) {
    console.warn("paid session with no order reference", session?.id ?? "unknown");
    return response({ ignored: "missing order reference" });
  }

  const { data: order, error: orderErr } = await supabase
    .from("{{PREFIX}}_orders")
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
    .from("{{PREFIX}}_orders")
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
      .from("{{PREFIX}}_orders")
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

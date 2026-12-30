import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "apikey, authorization, content-type",
  "Access-Control-Allow-Methods": "POST,OPTIONS",
};
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_BODY_BYTES = 750_000;   // 250,000 Thai letters
const FX_USD_PER_THB = 1 / 32.8;
const GARMENTS: Record<string, { name: string; base: number; kind: "top" | "bottom" }> = {
  "mx-jersey": { name: "MX Race Jersey", base: 129000, kind: "top" },
  "mx-pants": { name: "MX Race Pants", base: 289000, kind: "bottom" },
  "bmx-jersey": { name: "BMX Race Jersey", base: 109000, kind: "top" },
  "adv-shirt": { name: "Adventure Shirt", base: 149000, kind: "top" },
};
const TIERS = [
  { min: 1, mult: 1 },
  { min: 5, mult: 0.92 },
  { min: 10, mult: 0.84 },
  { min: 20, mult: 0.75 },
  { min: 50, mult: 0.68 },
];
// Delivery in satang: the first garment, then each extra one. Pants cost more
// because they weigh more. apparel.html shows its own copy of these figures and
// of the Thailand test, so change both together.
const DELIVERY = {
  thailand: { first: 8000, top: 1500, bottom: 4000 },
  overseas: { first: 110000, top: 15000, bottom: 40000 },
};
const SIZES_TOP = new Set(["YS", "YM", "YL", "S", "M", "L", "XL", "2XL", "3XL", "4XL", "5XL"]);
const SIZES_BOTTOM = new Set(['20"', '22"', '24"', '26"', '28"', '30"', '32"', '34"', '36"', '38"', '40"']);

function json(body: unknown, status: number, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store", ...extra },
  });
}

function getClientIp(req: Request): string {
  return (
    req.headers.get("cf-connecting-ip") ||
    req.headers.get("x-nf-client-connection-ip") ||
    req.headers.get("x-real-ip") ||
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown"
  ).trim().slice(0, 100);
}

async function hashIp(ip: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(SERVICE_ROLE_KEY + ":" + ip),
  );
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function takeRateLimit(ip: string) {
  const { data, error } = await supabase.rpc("consume_crf_order_rate_limit", {
    p_ip_hash: await hashIp(ip),
    p_limit: 3,
    p_window_seconds: 3600,
  });
  if (error) throw new Error("Rate limiter unavailable");
  const row = Array.isArray(data) ? data[0] : data;
  return row as { allowed: boolean; retry_after_seconds: number } | null;
}

function unitPrice(base: number, count: number) {
  let mult = TIERS[0].mult;
  for (const tier of TIERS) if (count >= tier.min) mult = tier.mult;
  return Math.round(base * mult / 100) * 100;
}

function deliveryPrice(country: string, kind: "top" | "bottom", count: number) {
  const rate = DELIVERY[/^(thailand|ประเทศไทย|ไทย)$/i.test(country) ? "thailand" : "overseas"];
  return rate.first + rate[kind] * (count - 1);
}

function safeJsonSize(value: unknown, maxChars: number) {
  try {
    return JSON.stringify(value).length <= maxChars;
  } catch {
    return false;
  }
}

// Keeps at most maxBytes in memory and throws the rest away. req.text() would
// hold the whole body, however big, and anyone can call this. Don't return at the
// cap instead: Supabase then never sends the reply and the caller hangs.
async function readBody(req: Request, maxBytes: number): Promise<string | null> {
  const decoder = new TextDecoder();
  let size = 0, text = "";
  for await (const chunk of req.body ?? []) {
    size += chunk.length;
    if (size <= maxBytes) text += decoder.decode(chunk, { stream: true });
  }
  return size > maxBytes ? null : text + decoder.decode();
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) return json({ error: "Order service is not configured" }, 503);

  let body: any;
  try {
    const raw = await readBody(req, MAX_BODY_BYTES);
    if (raw === null) return json({ error: "Order details are too large" }, 413);
    body = JSON.parse(raw);
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  const garmentKey = typeof body?.garment_key === "string" ? body.garment_key : "";
  const garment = GARMENTS[garmentKey];
  const name = typeof body?.customer_name === "string" ? body.customer_name.trim().slice(0, 200) : "";
  const email = typeof body?.customer_email === "string" ? body.customer_email.trim().toLowerCase().slice(0, 254) : "";
  const rosterInput = Array.isArray(body?.roster) ? body.roster : [];
  const zones = body?.zones && typeof body.zones === "object" && !Array.isArray(body.zones) ? body.zones : {};
  const clubName = typeof body?.club_name === "string" ? body.club_name.trim().slice(0, 200) : "";
  const notes = typeof body?.notes === "string" ? body.notes.trim().slice(0, 2000) : "";

  const ship = (key: string, max: number) => {
    const value = body?.shipping_address?.[key];
    return typeof value === "string" ? value.trim().slice(0, max) : "";
  };
  const shippingAddress = {
    address: ship("address", 300),
    city: ship("city", 100),
    postcode: ship("postcode", 20),
    country: ship("country", 60),
    phone: ship("phone", 30),
  };

  if (!garment || name.length < 2 || !EMAIL_RE.test(email) || rosterInput.length < 1 || rosterInput.length > 100) {
    return json({ error: "Invalid order details" }, 400);
  }
  // The postcode is optional because some countries have none.
  if (
    !shippingAddress.address || !shippingAddress.city || !shippingAddress.country ||
    shippingAddress.phone.replace(/\D/g, "").length < 6
  ) {
    return json({ error: "Delivery address is incomplete" }, 400);
  }
  if (!safeJsonSize(zones, 100_000) || !safeJsonSize(rosterInput, 100_000)) {
    return json({ error: "Artwork or roster details are too large" }, 413);
  }

  const cleanRoster = rosterInput.map((r: any) => ({
    name: typeof r?.name === "string" ? r.name.trim().slice(0, 100) : "",
    number: typeof r?.number === "string" ? r.number.replace(/\D/g, "").slice(0, 3) : "",
    size: typeof r?.size === "string" ? r.size.slice(0, 8) : "",
    qty: Number.isInteger(r?.qty) ? r.qty : 0,
  }));
  const sizes = garment.kind === "top" ? SIZES_TOP : SIZES_BOTTOM;
  if (cleanRoster.some((r: any) => !r.name || r.qty < 1 || r.qty > 99 || !sizes.has(r.size))) {
    return json({ error: "Invalid rider roster" }, 400);
  }

  const unitCount = cleanRoster.reduce((sum: number, r: any) => sum + r.qty, 0);
  // Above 9,000 the dearest order, pants sent overseas, overflows total_cents.
  if (unitCount < 1 || unitCount > 9000) return json({ error: "Invalid rider quantities" }, 400);
  const unitPriceCents = unitPrice(garment.base, unitCount);
  const deliveryCents = deliveryPrice(shippingAddress.country, garment.kind, unitCount);
  const totalCents = unitPriceCents * unitCount + deliveryCents;

  try {
    const rate = await takeRateLimit(getClientIp(req));
    if (!rate?.allowed) {
      return json({ error: "Too many order attempts. Please try again later." }, 429, {
        "Retry-After": String(rate?.retry_after_seconds ?? 3600),
      });
    }
  } catch (error) {
    console.error("apparel order rate limiter failed:", error instanceof Error ? error.message : "unknown");
    return json({ error: "Order service is temporarily unavailable." }, 503);
  }

  // The trigger in migration 003 also replaces these values. Supplying them
  // here keeps the function safe before and after that migration is applied.
  const proposedId = "CRFA-" + crypto.randomUUID().replace(/-/g, "").toUpperCase();
  const proposedApprovalToken = crypto.randomUUID();
  const proposedDownloadToken = crypto.randomUUID();

  const { data, error } = await supabase
    .from("crf_apparel_orders")
    .insert({
      id: proposedId,
      approval_token: proposedApprovalToken,
      download_token: proposedDownloadToken,
      garment: garment.name,
      club_name: clubName || null,
      customer_name: name,
      customer_email: email,
      notes: notes || null,
      shipping_address: shippingAddress,
      zones,
      roster: cleanRoster,
      unit_count: unitCount,
      unit_price_cents: unitPriceCents,
      delivery_cents: deliveryCents,
      total_cents: totalCents,
      currency: "THB",
      fx_usd_per_thb: FX_USD_PER_THB,
    })
    .select("id, approval_token, download_token")
    .single();

  if (error || !data) {
    console.error("apparel order insert failed", error?.message ?? "no row returned");
    return json({ error: "Could not save order" }, 500);
  }

  let notificationSent = false;
  try {
    const notifyResponse = await fetch(SUPABASE_URL + "/functions/v1/apparel-notify", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": SERVICE_ROLE_KEY,
        "Authorization": "Bearer " + SERVICE_ROLE_KEY,
      },
      body: JSON.stringify({ order_id: data.id, token: data.approval_token }),
      signal: AbortSignal.timeout(8000),
    });
    if (notifyResponse.ok) {
      const notifyData = await notifyResponse.json();
      notificationSent = notifyData?.sent === true;
    } else {
      console.warn("apparel notification was not sent:", notifyResponse.status);
    }
  } catch (error) {
    console.warn("apparel notification was not sent:", error instanceof Error ? error.message : "unknown");
  }

  return json({
    order_id: data.id,
    approval_token: data.approval_token,
    unit_price_cents: unitPriceCents,
    delivery_cents: deliveryCents,
    total_cents: totalCents,
    currency: "THB",
    fx_usd_per_thb: FX_USD_PER_THB,
    notification_sent: notificationSent,
  }, 201);
});

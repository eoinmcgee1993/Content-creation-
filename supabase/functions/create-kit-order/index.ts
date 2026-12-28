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
const MAX_BODY_CHARS = 2_500_000;
const MAX_SVG_BYTES = 2 * 1024 * 1024;
const ORDER_ID_RE = /^CRF-[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i;
const ALLOWED_MODEL = "Honda CRF250L (2007-2020)";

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
    p_limit: 5,
    p_window_seconds: 3600,
  });
  if (error) throw new Error("Rate limiter unavailable");
  const row = Array.isArray(data) ? data[0] : data;
  return row as { allowed: boolean; retry_after_seconds: number } | null;
}

function validEmail(value: string) {
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function safeSvg(value: string) {
  const svg = value.trim();
  if (!svg || new TextEncoder().encode(svg).length > MAX_SVG_BYTES) return false;
  if (!/^<svg[\s>]/i.test(svg) && !/^<\?xml[^>]*>\s*<svg[\s>]/i.test(svg)) return false;
  return !/<script\b|<foreignObject\b|<iframe\b|<object\b|<embed\b|<!DOCTYPE|<!ENTITY|on[a-z]+\s*=|javascript:|data:text\/html|@import\b|url\(\s*["']?https?:|(?:href|xlink:href)\s*=\s*["']https?:/i.test(svg);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) return json({ error: "Order service is not configured" }, 503);

  let body: any;
  try {
    const raw = await req.text();
    if (raw.length > MAX_BODY_CHARS) return json({ error: "Order payload is too large" }, 413);
    body = JSON.parse(raw);
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  const orderId = typeof body?.order_id === "string" ? body.order_id.trim() : "";
  const model = typeof body?.model === "string" ? body.model.trim() : "";
  const fulfilment = typeof body?.fulfilment === "string" ? body.fulfilment.trim() : "";
  const name = typeof body?.customer_name === "string" ? body.customer_name.trim().slice(0, 100) : "";
  const email = typeof body?.customer_email === "string" ? body.customer_email.trim().toLowerCase().slice(0, 254) : "";
  const notes = typeof body?.notes === "string" ? body.notes.trim().slice(0, 1000) : "";
  const zones = body?.zones;
  const svg = typeof body?.svg === "string" ? body.svg : "";

  if (!ORDER_ID_RE.test(orderId)) return json({ error: "Invalid order reference" }, 400);
  if (model !== ALLOWED_MODEL || fulfilment !== "digital") return json({ error: "Unsupported order type" }, 400);
  if (name.length < 2 || !validEmail(email)) return json({ error: "Enter a valid name and email address" }, 400);
  if (!zones || typeof zones !== "object" || Array.isArray(zones) || JSON.stringify(zones).length > 100_000) {
    return json({ error: "Invalid design-zone data" }, 400);
  }
  if (!safeSvg(svg)) return json({ error: "The artwork file is invalid or contains unsupported content" }, 400);

  try {
    const rate = await takeRateLimit(getClientIp(req));
    if (!rate?.allowed) {
      return json({ error: "Too many order attempts. Please try again later." }, 429, {
        "Retry-After": String(rate?.retry_after_seconds ?? 3600),
      });
    }
  } catch (error) {
    console.error("kit order rate limiter failed:", error instanceof Error ? error.message : "unknown");
    return json({ error: "Order service is temporarily unavailable" }, 503);
  }

  const downloadToken = crypto.randomUUID();
  const { error: orderError } = await supabase.from("crf_orders").insert({
    id: orderId,
    model,
    fulfilment,
    customer_name: name,
    customer_email: email,
    notes: notes || null,
    zones,
    download_token: downloadToken,
    payment_status: "unpaid",
    paid_at: null,
    stripe_session_id: null,
    stripe_payment_intent: null,
  });

  if (orderError) {
    console.error("kit order insert failed:", orderError.message);
    return json({ error: "Could not create the order. Please try again." }, 409);
  }

  // `bytes` is a generated column (length(svg)). Sending a value for it makes
  // Postgres refuse the row, which failed every kit order until this was found.
  const { error: fileError } = await supabase.from("crf_order_files").insert({
    order_id: orderId,
    svg,
  });

  if (fileError) {
    await supabase.from("crf_orders").delete().eq("id", orderId);
    console.error("kit artwork insert failed:", fileError.message);
    return json({ error: "Could not store the artwork file. Please try again." }, 500);
  }

  return json({ order_id: orderId, download_token: downloadToken }, 201);
});

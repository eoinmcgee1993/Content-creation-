import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

// Saves an order and the file it unlocks. The browser has no access to any
// table, so this is the only way in, and every order passes the checks and the
// hourly limit below.

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "apikey, authorization, content-type",
  "Access-Control-Allow-Methods": "POST,OPTIONS",
};
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_BODY_BYTES = 2_500_000;
const MAX_SVG_BYTES = 2 * 1024 * 1024;
// Replace with the names of what you sell. Anything else is refused.
const PRODUCTS = new Set(["Example product"]);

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

// "kit" keeps this count apart from create-apparel-order's, which has its own
// limit and uses the same table.
async function hashIp(ip: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(SERVICE_ROLE_KEY + ":kit:" + ip),
  );
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function takeRateLimit(ip: string) {
  const { data, error } = await supabase.rpc("consume_{{PREFIX}}_order_rate_limit", {
    p_ip_hash: await hashIp(ip),
    p_limit: 5,
    p_window_seconds: 3600,
  });
  if (error) throw new Error("Rate limiter unavailable");
  const row = Array.isArray(data) ? data[0] : data;
  return row as { allowed: boolean; retry_after_seconds: number } | null;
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

// The file comes from a stranger and may be opened by you or your printer. A list
// of banned things always misses one, so this allows plain drawing and refuses
// the rest: scripts, <style>, animation, web links, and the comments and escapes
// that can hide them. Add a tag here if your own designs need it.
const DRAWING_TAGS = new Set((
  "svg g defs symbol use path rect circle ellipse line polyline polygon text tspan textPath image " +
  "clipPath mask pattern marker linearGradient radialGradient stop filter title desc"
).split(" "));
// A link may point inside the file or be an embedded picture, never the web.
const LOCAL_REF = /^(?:#|data:image\/(?:png|jpeg|gif|webp);base64,)/;

function safeSvg(value: string) {
  if (new TextEncoder().encode(value).length > MAX_SVG_BYTES) return false;
  const svg = value.trim().replace(/^<\?xml[^>]*\?>\s*/, "");
  if (!/^<svg[\s>]/.test(svg)) return false;
  if (/<[!?]|\\|&(?!(?:amp|lt|gt|quot|apos);)/.test(svg)) return false;
  for (const [, tag] of svg.matchAll(/<\/?([^\s\/>]*)/g)) {
    if (!DRAWING_TAGS.has(tag) && !/^fe[A-Z][A-Za-z]+$/.test(tag)) return false;
  }
  if (/\bon[a-z]+\s*=|xml:base|image-set\(/i.test(svg)) return false;
  const refs = [
    ...svg.matchAll(/(?:href|\bsrc|\bsrcset)\s*=\s*["']?\s*([^"'\s>]*)/gi),
    ...svg.matchAll(/url\(\s*(?:["']|&quot;|&apos;)?\s*([^)]*)/gi),
  ];
  return refs.every(([, ref]) => LOCAL_REF.test(ref));
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) return json({ error: "Order service is not configured" }, 503);

  let body: any;
  try {
    const raw = await readBody(req, MAX_BODY_BYTES);
    if (raw === null) return json({ error: "Order is too large" }, 413);
    body = JSON.parse(raw);
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  const product = typeof body?.product === "string" ? body.product.trim() : "";
  const name = typeof body?.customer_name === "string" ? body.customer_name.trim().slice(0, 200) : "";
  const email = typeof body?.customer_email === "string" ? body.customer_email.trim().toLowerCase().slice(0, 254) : "";
  const notes = typeof body?.notes === "string" ? body.notes.trim().slice(0, 2000) : "";
  const zones = body?.zones && typeof body.zones === "object" && !Array.isArray(body.zones) ? body.zones : {};
  // The example sells a design the customer made on your page, so the file comes
  // from the browser. If you sell one fixed file, don't take it from the request:
  // load your own here.
  const svg = typeof body?.svg === "string" ? body.svg : "";

  if (!PRODUCTS.has(product)) return json({ error: "Unknown product" }, 400);
  if (name.length < 2 || !EMAIL_RE.test(email)) return json({ error: "Enter a valid name and email address" }, 400);
  if (JSON.stringify(zones).length > 100_000) return json({ error: "Order details are too large" }, 413);
  if (!safeSvg(svg)) return json({ error: "The file is invalid or contains unsupported content" }, 400);

  try {
    const rate = await takeRateLimit(getClientIp(req));
    if (!rate?.allowed) {
      return json({ error: "Too many order attempts. Please try again later." }, 429, {
        "Retry-After": String(rate?.retry_after_seconds ?? 3600),
      });
    }
  } catch (error) {
    console.error("order rate limiter failed:", error instanceof Error ? error.message : "unknown");
    return json({ error: "Order service is temporarily unavailable." }, 503);
  }

  // Generated here, on the server. The browser never chooses an id or a token.
  const orderId = crypto.randomUUID();
  const downloadToken = crypto.randomUUID();

  const { error: orderError } = await supabase.from("{{PREFIX}}_orders").insert({
    id: orderId,
    download_token: downloadToken,
    model: product,
    fulfilment: "digital",
    customer_name: name,
    customer_email: email,
    notes: notes || null,
    zones,
  });
  if (orderError) {
    console.error("order insert failed:", orderError.message);
    return json({ error: "Could not save order" }, 500);
  }

  // `bytes` is worked out by Postgres. Naming it here makes the insert fail.
  const { error: fileError } = await supabase.from("{{PREFIX}}_order_files").insert({ order_id: orderId, svg });
  if (fileError) {
    // An order with no file could be paid for and never delivered.
    await supabase.from("{{PREFIX}}_orders").delete().eq("id", orderId);
    console.error("order file insert failed:", fileError.message);
    return json({ error: "Could not save order" }, 500);
  }

  return json({ order_id: orderId, download_token: downloadToken }, 201);
});

const DEFAULT_ALLOWED_ORIGINS = [
  "https://tireswap.app",
  "https://www.tireswap.app",
  "http://localhost:5173",
  "http://localhost:4173",
];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SOURCES = new Set(["results", "home", "explore"]);
const MAX_BODY_BYTES = 4096;
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX = 20;

const rateBuckets = new Map();
let cachedList = null;

export default {
  async fetch(request, env) {
    return handleRequest(request, env);
  },
};

export async function handleRequest(request, env = {}, fetchImpl = fetch) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const origin = request.headers.get("Origin") || "";
  const allowedOrigins = parseOrigins(env.ALLOWED_ORIGINS);
  const originAllowed = origin !== "" && allowedOrigins.includes(origin);
  const cors = originAllowed ? corsHeaders(origin) : {};

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: originAllowed ? cors : {} });
  }

  if (request.method === "GET" && (path === "/" || path === "/health")) {
    return json({ ok: true }, 200, cors);
  }

  if (
    request.method !== "POST" ||
    (path !== "/subscribe" && path !== "/api/subscribe")
  ) {
    return json({ error: "not_found" }, 404, cors);
  }

  if (!originAllowed) {
    return json({ error: "forbidden_origin" }, 403, {});
  }

  const bodyText = await request.text();
  if (new TextEncoder().encode(bodyText).byteLength > MAX_BODY_BYTES) {
    return json({ error: "request_too_large" }, 413, cors);
  }

  let input;
  try {
    input = JSON.parse(bodyText);
  } catch {
    return json({ error: "invalid_json" }, 400, cors);
  }

  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return json({ error: "invalid_request" }, 400, cors);
  }

  if (typeof input.website === "string" && input.website.trim() !== "") {
    return json({ ok: true, state: "confirmation_sent" }, 200, cors);
  }

  const email = normalizeEmail(input.email);
  if (!isValidEmail(email)) {
    return json({ error: "invalid_email" }, 400, cors);
  }

  const city = cleanText(input.city, 80);
  if (!city) {
    return json({ error: "invalid_city" }, 400, cors);
  }

  const province = cleanText(input.province, 20).toUpperCase();
  const springDate = input.springDate == null ? null : String(input.springDate);
  const fallDate = input.fallDate == null ? null : String(input.fallDate);

  if (
    (springDate !== null && !isValidDate(springDate)) ||
    (fallDate !== null && !isValidDate(fallDate))
  ) {
    return json({ error: "invalid_date" }, 400, cors);
  }

  if (springDate === null && fallDate === null) {
    return json({ error: "no_dates" }, 400, cors);
  }

  if (input.consent !== true) {
    return json({ error: "consent_required" }, 400, cors);
  }

  if (env.DISABLE_RATE_LIMIT !== "true" && rateLimited(clientIp(request))) {
    return json({ error: "rate_limited" }, 429, cors, { "Retry-After": "600" });
  }

  if (!env.EMAILOCTOPUS_API_KEY) {
    console.error("emailoctopus_config_missing");
    return json({ error: "not_configured" }, 500, cors);
  }

  try {
    const state = await subscribeWithEmailOctopus({
      env,
      fetchImpl,
      email,
      city,
      province,
      springDate,
      fallDate,
      newsOffers: input.newsOffers === true,
      source: SOURCES.has(input.source) ? input.source : "results",
    });
    return json({ ok: true, state }, 200, cors);
  } catch (error) {
    console.error(
      "emailoctopus_request_failed",
      error instanceof Error ? error.message : "unknown",
    );
    return json({ error: "email_service_unavailable" }, 502, cors);
  }
}

async function subscribeWithEmailOctopus({
  env,
  fetchImpl,
  email,
  city,
  province,
  springDate,
  fallDate,
  newsOffers,
  source,
}) {
  const base = (env.EMAILOCTOPUS_API_BASE || "https://api.emailoctopus.com").replace(
    /\/+$/,
    "",
  );
  const headers = {
    Authorization: `Bearer ${env.EMAILOCTOPUS_API_KEY}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  const listId = encodeURIComponent(await resolveListId(env, fetchImpl, base, headers));

  const baseFields = {
    City: city,
    Province: province,
    SignupSource: source,
    NewsOffers: newsOffers ? "yes" : "",
  };
  const createFields = { ...baseFields };
  if (springDate !== null) createFields.SpringDate = springDate;
  if (fallDate !== null) createFields.FallDate = fallDate;

  const createRes = await fetchImpl(`${base}/lists/${listId}/contacts`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      email_address: email,
      fields: createFields,
      status: "pending",
    }),
  });

  if (createRes.ok) {
    return "confirmation_sent";
  }

  if (createRes.status !== 409) {
    throw new Error(`create_${createRes.status}${await safeErrorDetail(createRes)}`);
  }

  const updateFields = {
    ...baseFields,
    SpringDate: springDate,
    FallDate: fallDate,
  };
  const updateRes = await fetchImpl(`${base}/lists/${listId}/contacts`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ email_address: email, fields: updateFields }),
  });

  if (!updateRes.ok) {
    throw new Error(`update_${updateRes.status}${await safeErrorDetail(updateRes)}`);
  }

  const updated = await updateRes.json().catch(() => null);
  const status = updated && typeof updated === "object" ? updated.status : null;

  if (status === "unsubscribed") {
    const reviveRes = await fetchImpl(`${base}/lists/${listId}/contacts`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        email_address: email,
        fields: updateFields,
        status: "pending",
      }),
    });
    if (!reviveRes.ok) {
      throw new Error(`revive_${reviveRes.status}${await safeErrorDetail(reviveRes)}`);
    }
    return "confirmation_sent";
  }

  if (status === "subscribed") {
    return "updated";
  }

  if (status === "pending") {
    const resendRes = await fetchImpl(`${base}/lists/${listId}/contacts`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        email_address: email,
        fields: updateFields,
        status: "pending",
      }),
    });
    if (!resendRes.ok) {
      throw new Error(`resend_${resendRes.status}${await safeErrorDetail(resendRes)}`);
    }
    return "confirmation_sent";
  }

  return "confirmation_sent";
}

async function resolveListId(env, fetchImpl, base, headers) {
  if (env.EMAILOCTOPUS_LIST_ID) {
    return env.EMAILOCTOPUS_LIST_ID;
  }
  const wantedName = env.EMAILOCTOPUS_LIST_NAME || "TireSwap reminders";
  if (cachedList && cachedList.base === base && cachedList.name === wantedName) {
    return cachedList.id;
  }
  const response = await fetchImpl(`${base}/lists`, { method: "GET", headers });
  if (!response.ok) {
    throw new Error(`lists_${response.status}`);
  }
  const data = await response.json().catch(() => null);
  const lists = Array.isArray(data?.data)
    ? data.data.filter((item) => item && typeof item.id === "string")
    : [];
  const normalized = (name) => name.trim().toLowerCase();
  const wanted = normalized(wantedName);
  const list =
    lists.find((item) => normalized(String(item.name ?? "")) === wanted) ||
    (lists.length === 1 ? lists[0] : null);
  if (!list) {
    throw new Error(`list_not_found:${lists.length}`);
  }
  cachedList = { base, name: wantedName, id: list.id };
  return list.id;
}

function parseOrigins(value) {
  if (typeof value !== "string" || value.trim() === "") {
    return DEFAULT_ALLOWED_ORIGINS;
  }
  return value
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function json(body, status, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...headers,
    },
  });
}

function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function isValidEmail(email) {
  return email.length >= 3 && email.length <= 254 && EMAIL_RE.test(email);
}

function cleanText(value, maxLength) {
  if (typeof value !== "string") {
    return "";
  }
  return value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function isValidDate(value) {
  if (!DATE_RE.test(value)) {
    return false;
  }
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function clientIp(request) {
  return request.headers.get("CF-Connecting-IP") || "unknown";
}

function rateLimited(ip, now = Date.now()) {
  if (rateBuckets.size > 5000) {
    rateBuckets.clear();
  }
  const bucket = rateBuckets.get(ip);
  if (!bucket || now - bucket.start >= RATE_LIMIT_WINDOW_MS) {
    rateBuckets.set(ip, { start: now, count: 1 });
    return false;
  }
  bucket.count += 1;
  return bucket.count > RATE_LIMIT_MAX;
}

async function safeErrorDetail(response) {
  try {
    const data = await response.json();
    if (data && Array.isArray(data.errors)) {
      const pointers = data.errors
        .map((error) => error && error.pointer)
        .filter((pointer) => typeof pointer === "string")
        .slice(0, 3);
      return pointers.length > 0 ? `:${pointers.join(",")}` : "";
    }
    if (data && typeof data.type === "string") {
      return `:${data.type.split("#").pop()}`;
    }
  } catch {
    return "";
  }
  return "";
}

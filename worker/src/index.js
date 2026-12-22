import { LOCATIONS } from "./locations.js";
import { md5Hex } from "./md5.js";
import { signUpdateToken, verifyUpdateToken } from "./update-token.js";

export { SignupCap } from "./signup-cap.js";

const DEFAULT_ALLOWED_ORIGINS = [
  "https://tireswap.app",
  "https://www.tireswap.app",
];
const DEFAULT_TURNSTILE_HOSTNAMES = ["tireswap.app", "www.tireswap.app"];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SOURCES = new Set(["results", "home", "explore"]);
const MAX_BODY_BYTES = 4096;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 10;
const RATE_LIMIT_MAX_BUCKETS = 5000;
const TURNSTILE_VERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const DEFAULT_DAILY_SIGNUP_CAP = 1000;
const SIGNUP_CAP_OBJECT_NAME = "daily-signup-cap";
const SIGNUP_CAP_MAX = 1_000_000;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const rateBuckets = new Map();
const blockedUntil = new Map();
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

  const route = request.method === "POST" ? resolvePostRoute(path) : null;
  if (!route) {
    return json({ error: "not_found" }, 404, cors);
  }

  if (!originAllowed) {
    return json({ error: "forbidden_origin" }, 403, {});
  }

  // Rate-limit before reading the body so oversized or malformed requests
  // cannot force body buffering or parsing. Route, origin and preflight checks
  // stay ahead of it.
  if (env.DISABLE_RATE_LIMIT !== "true") {
    if (await rateLimited(request, env)) {
      return json({ error: "rate_limited" }, 429, { ...cors, "Retry-After": "60" });
    }
  }

  const declaredLength = parseContentLength(request.headers.get("Content-Length"));
  if (declaredLength !== null && declaredLength > MAX_BODY_BYTES) {
    return json({ error: "request_too_large" }, 413, cors);
  }

  const bodyResult = await readRequestBody(request);
  if (!bodyResult.ok) {
    return json({ error: "request_too_large" }, 413, cors);
  }
  const bodyText = bodyResult.text;

  let input;
  try {
    input = JSON.parse(bodyText);
  } catch {
    return json({ error: "invalid_json" }, 400, cors);
  }

  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return json({ error: "invalid_request" }, 400, cors);
  }

  if (route === "update_lookup" || route === "update_save") {
    return handleUpdateRequest({
      request,
      env,
      fetchImpl,
      input,
      cors,
      save: route === "update_save",
    });
  }

  if (typeof input.website === "string" && input.website.trim() !== "") {
    return json({ ok: true, state: "confirmation_sent" }, 200, cors);
  }

  const email = normalizeEmail(input.email);
  if (!isValidEmail(email)) {
    return json({ error: "invalid_email" }, 400, cors);
  }

  const location = resolveLocation(input.city_id);
  if (!location) {
    return json({ error: "invalid_city" }, 400, cors);
  }
  const { city, province } = location;

  const springDate = input.springDate == null ? null : String(input.springDate);
  const fallDate = input.fallDate == null ? null : String(input.fallDate);
  const now = Date.now();

  if (
    (springDate !== null && !isValidReminderDate(springDate, now)) ||
    (fallDate !== null && !isValidReminderDate(fallDate, now))
  ) {
    return json({ error: "invalid_date" }, 400, cors);
  }

  if (springDate === null && fallDate === null) {
    return json({ error: "no_dates" }, 400, cors);
  }

  if (input.consent !== true) {
    return json({ error: "consent_required" }, 400, cors);
  }

  const turnstileToken =
    typeof input.turnstileToken === "string" ? input.turnstileToken.trim() : "";
  if (!turnstileToken) {
    return json({ error: "turnstile_failed" }, 400, cors);
  }

  if (!env.TURNSTILE_SECRET_KEY) {
    console.error("turnstile_config_missing");
    return json({ error: "not_configured" }, 500, cors);
  }

  if (!env.EMAILOCTOPUS_API_KEY) {
    console.error("emailoctopus_config_missing");
    return json({ error: "not_configured" }, 500, cors);
  }

  const verified = await verifyTurnstile({
    env,
    fetchImpl,
    token: turnstileToken,
    ip: clientIp(request),
  });
  if (!verified) {
    return json({ error: "turnstile_failed" }, 400, cors);
  }

  const day = utcDay(now);
  const reservation = await reserveDailySignup(env, day);
  if (!reservation.allowed) {
    if (reservation.notify) {
      await sendCapAlert(env, fetchImpl, {
        day,
        count: reservation.count,
        cap: reservation.cap,
      });
    }
    return json({ error: "daily_cap_reached" }, 429, {
      ...cors,
      "Retry-After": String(secondsUntilUtcMidnight(now)),
    });
  }

  try {
    const { state, created } = await subscribeWithEmailOctopus({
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
    // Duplicate addresses (EmailOctopus 409) and failed requests do not count
    // against the daily cap; only a newly created contact keeps its slot.
    if (!created) {
      await releaseDailySignup(env, day);
    }
    return json({ ok: true, state }, 200, cors);
  } catch (error) {
    await releaseDailySignup(env, day);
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
  if (env.UPDATE_TOKEN_SECRET) {
    createFields.UpdateToken = await signUpdateToken(email, env.UPDATE_TOKEN_SECRET);
  }

  const createRes = await fetchImpl(`${base}/lists/${listId}/contacts`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      email_address: email,
      fields: createFields,
      status: "pending",
    }),
  });

  // A 409 means the contact already exists. Never mutate an existing contact
  // from the public form and return the same response as a fresh signup so the
  // endpoint cannot be used to probe list membership or overwrite reminders.
  // `created` lets the caller release the daily cap slot for an existing
  // contact so duplicates never count as new signups.
  if (createRes.ok) {
    return { state: "confirmation_sent", created: true };
  }
  if (createRes.status === 409) {
    return { state: "confirmation_sent", created: false };
  }

  throw new Error(`create_${createRes.status}${await safeErrorDetail(createRes)}`);
}

function resolvePostRoute(path) {
  switch (path) {
    case "/subscribe":
    case "/api/subscribe":
      return "subscribe";
    case "/update/lookup":
    case "/api/update/lookup":
      return "update_lookup";
    case "/update":
    case "/api/update":
      return "update_save";
    default:
      return null;
  }
}

async function handleUpdateRequest({ request, env, fetchImpl, input, cors, save }) {
  const token = typeof input.token === "string" ? input.token.trim() : "";
  if (!token || token.length > 1024) {
    return json({ error: "invalid_token" }, 400, cors);
  }

  if (!env.UPDATE_TOKEN_SECRET) {
    console.error("update_token_config_missing");
    return json({ error: "not_configured" }, 500, cors);
  }
  if (!env.EMAILOCTOPUS_API_KEY) {
    console.error("emailoctopus_config_missing");
    return json({ error: "not_configured" }, 500, cors);
  }

  const contactId = await verifyUpdateToken(token, env.UPDATE_TOKEN_SECRET);
  if (!contactId) {
    return json({ error: "invalid_token" }, 400, cors);
  }

  let update;
  if (save) {
    const location = resolveLocation(input.city_id);
    if (!location) {
      return json({ error: "invalid_city" }, 400, cors);
    }
    const { city, province } = location;
    const springDate = input.springDate == null ? null : String(input.springDate);
    const fallDate = input.fallDate == null ? null : String(input.fallDate);
    const now = Date.now();
    if (
      (springDate !== null && !isValidReminderDate(springDate, now)) ||
      (fallDate !== null && !isValidReminderDate(fallDate, now))
    ) {
      return json({ error: "invalid_date" }, 400, cors);
    }
    if (springDate === null && fallDate === null) {
      return json({ error: "no_dates" }, 400, cors);
    }
    update = { city, province, springDate, fallDate };
  }

  try {
    const result = await updateContactWithEmailOctopus({
      env,
      fetchImpl,
      contactId,
      update,
    });
    if (result.error) {
      return json({ error: result.error }, result.status, cors);
    }
    return json(result.body, 200, cors);
  } catch (error) {
    console.error(
      "emailoctopus_request_failed",
      error instanceof Error ? error.message : "unknown",
    );
    return json({ error: "email_service_unavailable" }, 502, cors);
  }
}

async function updateContactWithEmailOctopus({ env, fetchImpl, contactId, update }) {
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

  const contactRes = await fetchImpl(`${base}/lists/${listId}/contacts/${contactId}`, {
    method: "GET",
    headers,
  });
  if (contactRes.status === 404) {
    return { error: "subscriber_not_found", status: 404 };
  }
  if (!contactRes.ok) {
    throw new Error(`get_contact_${contactRes.status}${await safeErrorDetail(contactRes)}`);
  }
  const contact = await contactRes.json().catch(() => null);
  if (!contact || typeof contact !== "object") {
    throw new Error("get_contact_invalid_response");
  }
  if (contact.status !== "subscribed") {
    return { error: "not_subscribed", status: 409 };
  }
  // The token only carries the contact id, so read the email back from the
  // contact and confirm it matches the id bound into the token before trusting
  // it for lookup output or updates.
  const email = normalizeEmail(contact.email_address);
  if (!isValidEmail(email) || md5Hex(email) !== contactId) {
    throw new Error("get_contact_email_mismatch");
  }

  if (!update) {
    const fields = contact.fields && typeof contact.fields === "object" ? contact.fields : {};
    const fieldDate = (value) =>
      typeof value === "string" && isValidDate(value) ? value : null;
    const city = typeof fields.City === "string" ? fields.City : "";
    const province = typeof fields.Province === "string" ? fields.Province : "";
    return {
      body: {
        ok: true,
        email,
        city,
        province,
        cityId: matchingLocationId(city, province),
        springDate: fieldDate(fields.SpringDate),
        fallDate: fieldDate(fields.FallDate),
      },
    };
  }

  // Update only the fields the subscriber controls. Status, email address,
  // signup source, and news/offers consent are left untouched, so editing a
  // reminder never resubscribes an address or triggers another confirmation.
  const updateRes = await fetchImpl(`${base}/lists/${listId}/contacts/${contactId}`, {
    method: "PUT",
    headers,
    body: JSON.stringify({
      fields: {
        City: update.city,
        Province: update.province,
        SpringDate: update.springDate,
        FallDate: update.fallDate,
      },
    }),
  });
  if (!updateRes.ok) {
    throw new Error(`update_contact_${updateRes.status}${await safeErrorDetail(updateRes)}`);
  }
  return { body: { ok: true, state: "updated" } };
}

async function verifyTurnstile({ env, fetchImpl, token, ip }) {
  const form = new URLSearchParams();
  form.set("secret", env.TURNSTILE_SECRET_KEY);
  form.set("response", token);
  if (ip && ip !== "unknown") form.set("remoteip", ip);

  try {
    const response = await fetchImpl(TURNSTILE_VERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    if (!response.ok) {
      return false;
    }
    const data = await response.json().catch(() => null);
    if (!data || data.success !== true) {
      return false;
    }
    const allowedHostnames = parseTurnstileHostnames(env.TURNSTILE_HOSTNAMES);
    return allowedHostnames.includes(normalizeHostname(data.hostname));
  } catch (error) {
    console.error(
      "turnstile_verify_failed",
      error instanceof Error ? error.message : "unknown",
    );
    return false;
  }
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

function parseTurnstileHostnames(value) {
  if (typeof value !== "string" || value.trim() === "") {
    return DEFAULT_TURNSTILE_HOSTNAMES;
  }
  return value
    .split(",")
    .map((hostname) => normalizeHostname(hostname))
    .filter(Boolean);
}

function normalizeHostname(value) {
  if (typeof value !== "string") {
    return "";
  }
  return value.trim().toLowerCase().replace(/\.+$/, "");
}

function parseContentLength(value) {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const length = Number(trimmed);
  return Number.isSafeInteger(length) ? length : null;
}

// Read the request body while enforcing MAX_BODY_BYTES. A readable body stream
// is consumed chunk by chunk and canceled as soon as the byte count exceeds the
// limit; requests without a stream fall back to request.text() with a post-read
// byte check. Returns { ok: false } when the body is too large.
async function readRequestBody(request) {
  const body = request.body;
  if (!body || typeof body.getReader !== "function") {
    const text = typeof request.text === "function" ? await request.text() : "";
    if (textEncoder.encode(text).byteLength > MAX_BODY_BYTES) {
      return { ok: false };
    }
    return { ok: true, text };
  }

  const reader = body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value) {
        continue;
      }
      const bytes =
        typeof value === "string"
          ? textEncoder.encode(value)
          : value instanceof ArrayBuffer
            ? new Uint8Array(value)
            : value;
      total += bytes.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        return { ok: false };
      }
      chunks.push(bytes);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // The reader release lock can throw if the stream was already canceled.
    }
  }

  if (chunks.length === 0) {
    return { ok: true, text: "" };
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: textDecoder.decode(combined) };
}

function parseDailySignupCap(value) {
  const raw = typeof value === "number" ? String(value) : value;
  if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
    const cap = Number(raw.trim());
    if (Number.isSafeInteger(cap) && cap <= SIGNUP_CAP_MAX) {
      return cap;
    }
  }
  return DEFAULT_DAILY_SIGNUP_CAP;
}

function utcDay(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

function secondsUntilUtcMidnight(now = Date.now()) {
  const date = new Date(now);
  const nextMidnight = Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate() + 1,
  );
  return Math.max(1, Math.ceil((nextMidnight - now) / 1000));
}

function signupCapStub(env) {
  const namespace = env.SIGNUP_CAP;
  if (
    !namespace ||
    typeof namespace.idFromName !== "function" ||
    typeof namespace.get !== "function"
  ) {
    return null;
  }
  return namespace.get(namespace.idFromName(SIGNUP_CAP_OBJECT_NAME));
}

// Reserve a slot before calling EmailOctopus so concurrent signups cannot
// overshoot the cap. The Durable Object serializes the check and increment; the
// slot is released again when the request does not create a new contact. A
// missing binding or a Durable Object failure logs signup_cap_unavailable and
// lets the signup through, matching the previous best-effort policy.
async function reserveDailySignup(env, day) {
  const cap = parseDailySignupCap(env.DAILY_SIGNUP_CAP);
  const stub = signupCapStub(env);
  if (!stub || typeof stub.fetch !== "function") {
    return { allowed: true, count: 0, cap, notify: false };
  }
  try {
    const response = await stub.fetch("https://signup-cap.internal/reserve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ day, cap }),
    });
    if (!response.ok) {
      throw new Error(`reserve_${response.status}`);
    }
    const result = await response.json();
    if (typeof result?.allowed !== "boolean") {
      throw new Error("reserve_invalid_response");
    }
    return {
      allowed: result.allowed,
      count: typeof result.count === "number" ? result.count : 0,
      cap: typeof result.cap === "number" ? result.cap : cap,
      notify: result.notify === true,
    };
  } catch (error) {
    console.error(
      "signup_cap_unavailable",
      error instanceof Error ? error.message : "unknown",
    );
    return { allowed: true, count: 0, cap, notify: false };
  }
}

async function releaseDailySignup(env, day) {
  const stub = signupCapStub(env);
  if (!stub || typeof stub.fetch !== "function") {
    return;
  }
  try {
    const response = await stub.fetch("https://signup-cap.internal/release", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ day }),
    });
    if (!response.ok) {
      console.error(`signup_cap_release_failed status=${response.status}`);
    }
  } catch (error) {
    console.error(
      "signup_cap_release_failed",
      error instanceof Error ? error.message : "unknown",
    );
  }
}

// One alert per UTC day when the cap first tips over: always an error log line
// for Workers Logs, plus a JSON webhook POST when SIGNUP_ALERT_WEBHOOK_URL is
// set (for example an ntfy or chat webhook). The Durable Object returns
// notify=true only on the first refusal of the day, so a flood of capped
// requests sends one alert, not thousands.
async function sendCapAlert(env, fetchImpl, { day, count, cap }) {
  console.error(`signup_daily_cap_reached date=${day} count=${count} cap=${cap}`);
  const webhook =
    typeof env.SIGNUP_ALERT_WEBHOOK_URL === "string"
      ? env.SIGNUP_ALERT_WEBHOOK_URL.trim()
      : "";
  if (!/^https:\/\//.test(webhook)) {
    return;
  }
  try {
    const response = await fetchImpl(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        event: "signup_daily_cap_reached",
        site: "tireswap.app",
        date: day,
        count,
        cap,
      }),
    });
    if (!response.ok) {
      console.error(`signup_cap_alert_failed status=${response.status}`);
    }
  } catch (error) {
    console.error(
      "signup_cap_alert_failed",
      error instanceof Error ? error.message : "unknown",
    );
  }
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

function matchingLocationId(city, province) {
  const wantedCity = typeof city === "string" ? city.trim().toLowerCase() : "";
  const wantedProvince =
    typeof province === "string" ? province.trim().toUpperCase() : "";
  if (!wantedCity || !wantedProvince) {
    return null;
  }
  for (const [id, [name, prov]] of Object.entries(LOCATIONS)) {
    if (name.toLowerCase() === wantedCity && prov.toUpperCase() === wantedProvince) {
      return id;
    }
  }
  return null;
}

function resolveLocation(cityId) {
  if (typeof cityId !== "string") {
    return null;
  }
  const id = cityId.trim();
  if (!/^[a-z0-9-]{1,64}$/.test(id)) {
    return null;
  }
  if (!Object.prototype.hasOwnProperty.call(LOCATIONS, id)) {
    return null;
  }
  const [city, province] = LOCATIONS[id];
  if (typeof city !== "string" || typeof province !== "string") {
    return null;
  }
  return { city, province: province.toUpperCase() };
}

function isValidDate(value) {
  if (!DATE_RE.test(value)) {
    return false;
  }
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// Reminder dates must be real dates between today and roughly 13 months ahead
// (UTC day granularity). This also rejects extreme years such as 0001 / 9999.
function isValidReminderDate(value, now = Date.now()) {
  if (!isValidDate(value)) {
    return false;
  }
  const minDate = new Date(now).toISOString().slice(0, 10);
  const maxDate = maxReminderDate(now);
  return value >= minDate && value <= maxDate;
}

function maxReminderDate(now = Date.now()) {
  const current = new Date(now);
  const targetFirst = new Date(
    Date.UTC(current.getUTCFullYear(), current.getUTCMonth() + 13, 1),
  );
  const targetYear = targetFirst.getUTCFullYear();
  const targetMonth = targetFirst.getUTCMonth();
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const day = Math.min(current.getUTCDate(), lastDay);
  return new Date(Date.UTC(targetYear, targetMonth, day))
    .toISOString()
    .slice(0, 10);
}

function clientIp(request) {
  return request.headers.get("CF-Connecting-IP") || "unknown";
}

function parseIpv6(input) {
  if (!/^[0-9a-f:.]+$/i.test(input)) {
    return null;
  }
  let address = input;
  let v4Tail = null;
  const v4Match = address.match(/^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (v4Match) {
    const octets = v4Match[2].split(".").map(Number);
    if (octets.some((octet) => octet < 0 || octet > 255)) {
      return null;
    }
    v4Tail = [(octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]];
    address = v4Match[1].endsWith("::")
      ? v4Match[1]
      : v4Match[1].slice(0, -1);
  }

  const parts = address.split("::");
  if (parts.length > 2) {
    return null;
  }
  const tailCount = v4Tail ? 2 : 0;
  let groups;
  if (parts.length === 2) {
    const left = parts[0] ? parts[0].split(":") : [];
    const right = parts[1] ? parts[1].split(":") : [];
    const missing = 8 - left.length - right.length - tailCount;
    if (missing < 1) {
      return null;
    }
    groups = [...left, ...Array(missing).fill("0"), ...right];
  } else {
    groups = address.split(":");
    if (groups.length + tailCount !== 8) {
      return null;
    }
  }

  const hextets = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) {
      return null;
    }
    hextets.push(parseInt(group, 16));
  }
  if (v4Tail) {
    hextets.push(...v4Tail);
  }
  return hextets.length === 8 ? hextets : null;
}

// Rate-limit IPv6 clients by their /64 prefix so one client cannot rotate
// addresses within its own allocation to reset the bucket. IPv4 is unchanged.
// IPv4-mapped IPv6 addresses collapse back to the embedded IPv4 address.
function rateLimitKey(rawIp) {
  const ip = typeof rawIp === "string" ? rawIp.trim().toLowerCase() : "";
  if (ip === "") {
    return "unknown";
  }
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) {
    return ip;
  }
  const zoneIndex = ip.indexOf("%");
  const withoutZone = zoneIndex === -1 ? ip : ip.slice(0, zoneIndex);
  const hextets = parseIpv6(withoutZone);
  if (!hextets) {
    return ip;
  }
  if (
    hextets[0] === 0 &&
    hextets[1] === 0 &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0 &&
    hextets[5] === 0xffff
  ) {
    const high = hextets[6];
    const low = hextets[7];
    return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
  }
  const prefix = hextets
    .slice(0, 4)
    .map((hextet) => hextet.toString(16))
    .join(":");
  return `${prefix}::/64`;
}

async function rateLimited(request, env) {
  const key = rateLimitKey(clientIp(request));
  const limiter = env.RATE_LIMITER;
  if (limiter && typeof limiter.limit === "function") {
    try {
      const result = await limiter.limit({ key });
      return !(result && result.success === true);
    } catch (error) {
      console.error(
        "rate_limit_binding_failed",
        error instanceof Error ? error.message : "unknown",
      );
    }
  }
  return memoryRateLimited(key);
}

// Bounded in-memory fallback for local development and for the case where the
// Workers rate limiting binding is unavailable. Blocked addresses are tracked
// separately so unrelated traffic cannot evict an active block.
export function memoryRateLimited(ip, now = Date.now()) {
  const key = rateLimitKey(ip);
  const blocked = blockedUntil.get(key);
  if (blocked !== undefined) {
    if (now < blocked) {
      return true;
    }
    blockedUntil.delete(key);
  }

  let bucket = rateBuckets.get(key);
  if (!bucket || now - bucket.start >= RATE_LIMIT_WINDOW_MS) {
    if (rateBuckets.size >= RATE_LIMIT_MAX_BUCKETS) {
      for (const [bucketKey, value] of rateBuckets) {
        if (now - value.start >= RATE_LIMIT_WINDOW_MS) {
          rateBuckets.delete(bucketKey);
        }
      }
      while (rateBuckets.size >= RATE_LIMIT_MAX_BUCKETS) {
        const oldest = rateBuckets.keys().next().value;
        if (oldest === undefined) break;
        rateBuckets.delete(oldest);
      }
    }
    bucket = { start: now, count: 0 };
    rateBuckets.set(key, bucket);
  }

  bucket.count += 1;
  if (bucket.count > RATE_LIMIT_MAX) {
    if (blockedUntil.size >= RATE_LIMIT_MAX_BUCKETS) {
      for (const [blockedKey, until] of blockedUntil) {
        if (now >= until) {
          blockedUntil.delete(blockedKey);
        }
      }
    }
    blockedUntil.set(key, bucket.start + RATE_LIMIT_WINDOW_MS);
    return true;
  }
  return false;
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

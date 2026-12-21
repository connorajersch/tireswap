import test from "node:test";
import assert from "node:assert/strict";
import { handleRequest } from "../src/index.js";

const env = {
  EMAILOCTOPUS_API_KEY: "test-key",
  EMAILOCTOPUS_LIST_ID: "list-1",
  ALLOWED_ORIGINS: "https://tireswap.app",
  DISABLE_RATE_LIMIT: "true",
};

const validBody = {
  email: "driver@example.com",
  city: "Toronto",
  province: "ON",
  springDate: "2027-04-25",
  fallDate: "2027-10-29",
  consent: true,
  newsOffers: false,
  source: "results",
  website: "",
};

const makeRequest = (body = validBody, { method = "POST", origin = "https://tireswap.app" } = {}) =>
  new Request("https://api.tireswap.app/subscribe", {
    method,
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
    },
    body: method === "GET" ? undefined : JSON.stringify(body),
  });

const mockFetch = (responses) => {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url: String(url), init });
    const next = responses.shift() ?? { status: 500, body: {} };
    return new Response(JSON.stringify(next.body), {
      status: next.status,
      headers: { "content-type": "application/json" },
    });
  };
  fn.calls = calls;
  return fn;
};

test("creates a pending contact and asks for confirmation", async () => {
  const fetchImpl = mockFetch([{ status: 201, body: { status: "pending" } }]);
  const response = await handleRequest(makeRequest(), env, fetchImpl);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.state, "confirmation_sent");
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "https://tireswap.app");
  assert.equal(fetchImpl.calls.length, 1);

  const call = fetchImpl.calls[0];
  assert.equal(call.url, "https://api.emailoctopus.com/lists/list-1/contacts");
  assert.equal(call.init.method, "POST");
  const sent = JSON.parse(call.init.body);
  assert.equal(sent.email_address, "driver@example.com");
  assert.equal(sent.status, "pending");
  assert.deepEqual(sent.fields, {
    City: "Toronto",
    Province: "ON",
    SignupSource: "results",
    NewsOffers: "",
    SpringDate: "2027-04-25",
    FallDate: "2027-10-29",
  });
});

test("updates an existing subscribed contact without changing status", async () => {
  const fetchImpl = mockFetch([
    { status: 409, body: {} },
    { status: 200, body: { status: "subscribed" } },
  ]);
  const response = await handleRequest(
    makeRequest({ ...validBody, fallDate: null }),
    env,
    fetchImpl,
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.state, "updated");
  assert.equal(fetchImpl.calls.length, 2);
  assert.equal(fetchImpl.calls[1].init.method, "PUT");
  const sent = JSON.parse(fetchImpl.calls[1].init.body);
  assert.equal(sent.status, undefined);
  assert.equal(sent.fields.SpringDate, "2027-04-25");
  assert.equal(sent.fields.FallDate, null);
});

test("resends confirmation for an existing pending contact", async () => {
  const fetchImpl = mockFetch([
    { status: 409, body: {} },
    { status: 200, body: { status: "pending" } },
    { status: 200, body: { status: "pending" } },
  ]);
  const response = await handleRequest(makeRequest(), env, fetchImpl);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.state, "confirmation_sent");
  assert.equal(fetchImpl.calls.length, 3);
  assert.equal(JSON.parse(fetchImpl.calls[2].init.body).status, "pending");
});

test("re-enters double opt-in for an unsubscribed contact", async () => {
  const fetchImpl = mockFetch([
    { status: 409, body: {} },
    { status: 200, body: { status: "unsubscribed" } },
    { status: 200, body: { status: "pending" } },
  ]);
  const response = await handleRequest(makeRequest(), env, fetchImpl);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.state, "confirmation_sent");
  assert.equal(fetchImpl.calls.length, 3);
  assert.equal(fetchImpl.calls[2].init.method, "PUT");
  assert.equal(JSON.parse(fetchImpl.calls[2].init.body).status, "pending");
});

test("rejects an invalid email before calling EmailOctopus", async () => {
  const fetchImpl = mockFetch([]);
  const response = await handleRequest(makeRequest({ ...validBody, email: "nope" }), env, fetchImpl);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "invalid_email");
  assert.equal(fetchImpl.calls.length, 0);
});

test("requires at least one reminder date", async () => {
  const fetchImpl = mockFetch([]);
  const response = await handleRequest(
    makeRequest({ ...validBody, springDate: null, fallDate: null }),
    env,
    fetchImpl,
  );
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "no_dates");
  assert.equal(fetchImpl.calls.length, 0);
});

test("requires express consent", async () => {
  const fetchImpl = mockFetch([]);
  const response = await handleRequest(makeRequest({ ...validBody, consent: false }), env, fetchImpl);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "consent_required");
  assert.equal(fetchImpl.calls.length, 0);
});

test("silently drops honeypot submissions", async () => {
  const fetchImpl = mockFetch([]);
  const response = await handleRequest(makeRequest({ ...validBody, website: "https://spam.test" }), env, fetchImpl);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).state, "confirmation_sent");
  assert.equal(fetchImpl.calls.length, 0);
});

test("rejects a disallowed origin", async () => {
  const fetchImpl = mockFetch([]);
  const response = await handleRequest(
    makeRequest(validBody, { origin: "https://evil.example" }),
    env,
    fetchImpl,
  );
  assert.equal(response.status, 403);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
  assert.equal(fetchImpl.calls.length, 0);
});

test("answers CORS preflight", async () => {
  const response = await handleRequest(
    makeRequest(validBody, { method: "OPTIONS" }),
    env,
    mockFetch([]),
  );
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "https://tireswap.app");
});

test("rejects oversized bodies", async () => {
  const fetchImpl = mockFetch([]);
  const response = await handleRequest(
    makeRequest({ ...validBody, city: "x".repeat(5000) }),
    env,
    fetchImpl,
  );
  assert.equal(response.status, 413);
  assert.equal(fetchImpl.calls.length, 0);
});

test("finds the TireSwap reminders list by name when no list ID is configured", async () => {
  const fetchImpl = mockFetch([
    {
      status: 200,
      body: { data: [{ id: "auto-list", name: "tireswap reminders" }] },
    },
    { status: 201, body: { status: "pending" } },
  ]);
  const response = await handleRequest(
    makeRequest(),
    { ...env, EMAILOCTOPUS_LIST_ID: "" },
    fetchImpl,
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).state, "confirmation_sent");
  assert.equal(fetchImpl.calls.length, 2);
  assert.equal(fetchImpl.calls[0].url, "https://api.emailoctopus.com/lists");
  assert.equal(fetchImpl.calls[0].init.method, "GET");
  assert.equal(fetchImpl.calls[1].url, "https://api.emailoctopus.com/lists/auto-list/contacts");
});

test("reports missing configuration", async () => {
  const fetchImpl = mockFetch([]);
  const response = await handleRequest(makeRequest(), { ...env, EMAILOCTOPUS_API_KEY: "" }, fetchImpl);
  assert.equal(response.status, 500);
  assert.equal((await response.json()).error, "not_configured");
  assert.equal(fetchImpl.calls.length, 0);
});

test("health check does not require an origin", async () => {
  const response = await handleRequest(
    new Request("https://api.tireswap.app/health"),
    env,
    mockFetch([]),
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
});

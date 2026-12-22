import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { handleRequest, memoryRateLimited } from "../src/index.js";
import { md5Hex } from "../src/md5.js";
import { SignupCap } from "../src/signup-cap.js";
import { signUpdateToken, verifyUpdateToken } from "../src/update-token.js";

const TURNSTILE_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const ALERT_WEBHOOK_URL = "https://alerts.example/tireswap";

const env = {
  EMAILOCTOPUS_API_KEY: "test-key",
  EMAILOCTOPUS_LIST_ID: "list-1",
  ALLOWED_ORIGINS: "https://tireswap.app",
  TURNSTILE_SECRET_KEY: "turnstile-secret",
  UPDATE_TOKEN_SECRET: "update-secret",
  DISABLE_RATE_LIMIT: "true",
};

const validBody = {
  email: "driver@example.com",
  city_id: "c-6167865",
  springDate: "2027-04-25",
  fallDate: "2027-10-29",
  consent: true,
  newsOffers: false,
  source: "results",
  website: "",
  turnstileToken: "turnstile-token",
};

const makeRequest = (
  body = validBody,
  {
    method = "POST",
    origin = "https://tireswap.app",
    headers = {},
    rawBody,
    duplex,
    path = "/subscribe",
  } = {},
) => {
  const requestHeaders = {
    Origin: origin,
    "Content-Type": "application/json",
    ...headers,
  };
  if (origin === "") {
    delete requestHeaders.Origin;
  }
  const init = { method, headers: requestHeaders };
  if (method !== "GET") {
    init.body = rawBody !== undefined ? rawBody : JSON.stringify(body);
    if (duplex) init.duplex = duplex;
  }
  return new Request(`https://api.tireswap.app${path}`, init);
};

const mockFetch = (
  emailOctopusResponses = [],
  { turnstileSuccess = true, turnstileHostname = "tireswap.app" } = {},
) => {
  const calls = [];
  const fn = async (url, init = {}) => {
    const href = String(url);
    calls.push({ url: href, init });
    if (href === TURNSTILE_URL) {
      const payload = { success: turnstileSuccess };
      if (turnstileHostname !== null) payload.hostname = turnstileHostname;
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (href === ALERT_WEBHOOK_URL) {
      return new Response("ok", {
        status: 200,
        headers: { "content-type": "text/plain" },
      });
    }
    const next = emailOctopusResponses.shift() ?? { status: 500, body: {} };
    return new Response(JSON.stringify(next.body ?? {}), {
      status: next.status,
      headers: { "content-type": "application/json" },
    });
  };
  fn.calls = calls;
  fn.turnstileCalls = () => calls.filter((call) => call.url === TURNSTILE_URL);
  fn.emailOctopusCalls = () =>
    calls.filter((call) => call.url.startsWith("https://api.emailoctopus.com"));
  fn.alertCalls = () => calls.filter((call) => call.url === ALERT_WEBHOOK_URL);
  return fn;
};

// In-memory stand-in for Durable Object storage: get/put over a Map plus a
// transacted variant whose calls run one at a time, matching the single
// address space of a real Durable Object.
const makeFakeCapStorage = () => {
  const data = new Map();
  const clone = (value) =>
    value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  const read = async (key) => clone(data.get(key));
  const write = async (key, value) => {
    data.set(key, clone(value));
  };
  let chain = Promise.resolve();
  return {
    data,
    get: read,
    put: write,
    transaction(closure) {
      const run = chain.then(() => closure({ get: read, put: write }));
      chain = run.then(
        () => {},
        () => {},
      );
      return run;
    },
  };
};

// Emulates the SIGNUP_CAP Durable Object namespace. The object's fetch handlers
// are serialized through a queue like the real input gate, so concurrent
// requests actually contend for the counter.
const makeFakeCapNamespace = () => {
  const objects = new Map();
  const objectFor = (name) => {
    if (!objects.has(name)) {
      const storage = makeFakeCapStorage();
      const instance = new SignupCap({ storage });
      let queue = Promise.resolve();
      objects.set(name, {
        storage,
        instance,
        fetch(input, init) {
          const request = input instanceof Request ? input : new Request(input, init);
          const run = queue.then(() => instance.fetch(request));
          queue = run.then(
            () => {},
            () => {},
          );
          return run;
        },
      });
    }
    return objects.get(name);
  };
  return {
    objects,
    idFromName(name) {
      return String(name);
    },
    get(id) {
      return objectFor(id);
    },
    state(name = "daily-signup-cap") {
      return objectFor(name).storage.data.get("state");
    },
  };
};

const utcDay = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

test("creates a pending contact and asks for confirmation", async () => {
  const fetchImpl = mockFetch([{ status: 201, body: { status: "pending" } }]);
  const response = await handleRequest(
    makeRequest(validBody, { headers: { "CF-Connecting-IP": "203.0.113.10" } }),
    env,
    fetchImpl,
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.state, "confirmation_sent");
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "https://tireswap.app");

  const turnstileCalls = fetchImpl.turnstileCalls();
  assert.equal(turnstileCalls.length, 1);
  assert.equal(turnstileCalls[0].init.method, "POST");
  const verified = new URLSearchParams(turnstileCalls[0].init.body);
  assert.equal(verified.get("secret"), "turnstile-secret");
  assert.equal(verified.get("response"), "turnstile-token");
  assert.equal(verified.get("remoteip"), "203.0.113.10");

  const octopusCalls = fetchImpl.emailOctopusCalls();
  assert.equal(octopusCalls.length, 1);
  const call = octopusCalls[0];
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
    UpdateToken: await signUpdateToken("driver@example.com", env.UPDATE_TOKEN_SECRET),
  });
});

test("returns the same confirmation_sent response when the contact already exists", async () => {
  const freshFetch = mockFetch([{ status: 201, body: { status: "pending" } }]);
  const freshResponse = await handleRequest(makeRequest(), env, freshFetch);
  const freshBody = await freshResponse.json();

  const existingFetch = mockFetch([{ status: 409, body: {} }]);
  const existingResponse = await handleRequest(makeRequest(), env, existingFetch);
  const existingBody = await existingResponse.json();

  assert.equal(existingResponse.status, freshResponse.status);
  assert.deepEqual(existingBody, freshBody);
  assert.equal(existingBody.state, "confirmation_sent");
  assert.equal(
    existingResponse.headers.get("Access-Control-Allow-Origin"),
    freshResponse.headers.get("Access-Control-Allow-Origin"),
  );
});

test("409 path does not issue a PUT or mutate an existing contact", async () => {
  const fetchImpl = mockFetch([{ status: 409, body: { status: "subscribed" } }]);
  const response = await handleRequest(makeRequest(), env, fetchImpl);

  assert.equal(response.status, 200);
  assert.equal((await response.json()).state, "confirmation_sent");
  const octopusCalls = fetchImpl.emailOctopusCalls();
  assert.equal(octopusCalls.length, 1);
  assert.equal(octopusCalls[0].init.method, "POST");
  assert.equal(
    fetchImpl.calls.some((call) => call.init && call.init.method === "PUT"),
    false,
  );
});

test("does not revive or re-email an unsubscribed contact", async () => {
  const fetchImpl = mockFetch([{ status: 409, body: { status: "unsubscribed" } }]);
  const response = await handleRequest(makeRequest(), env, fetchImpl);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.state, "confirmation_sent");
  const octopusCalls = fetchImpl.emailOctopusCalls();
  assert.equal(octopusCalls.length, 1);
  assert.equal(octopusCalls[0].init.method, "POST");
  const sent = JSON.parse(octopusCalls[0].init.body);
  assert.equal(sent.status, "pending");
  assert.equal(
    fetchImpl.calls.some((call) => call.init && call.init.method === "PUT"),
    false,
  );
});

test("rejects a Turnstile verification failure", async () => {
  const fetchImpl = mockFetch([{ status: 201, body: { status: "pending" } }], {
    turnstileSuccess: false,
  });
  const response = await handleRequest(makeRequest(), env, fetchImpl);

  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "turnstile_failed");
  assert.equal(fetchImpl.turnstileCalls().length, 1);
  assert.equal(fetchImpl.emailOctopusCalls().length, 0);
});

test("accepts a Turnstile verification for an allowed hostname", async () => {
  for (const hostname of ["tireswap.app", "www.tireswap.app", "TIRESWAP.APP"]) {
    const fetchImpl = mockFetch([{ status: 201, body: { status: "pending" } }], {
      turnstileHostname: hostname,
    });
    const response = await handleRequest(makeRequest(), env, fetchImpl);

    assert.equal(response.status, 200);
    assert.equal((await response.json()).state, "confirmation_sent");
    assert.equal(fetchImpl.turnstileCalls().length, 1);
    assert.equal(fetchImpl.emailOctopusCalls().length, 1);
  }
});

test("rejects a successful Turnstile verification with a foreign hostname", async () => {
  for (const hostname of ["evil.example", "tireswap.app.evil.example", ""]) {
    const fetchImpl = mockFetch([{ status: 201, body: { status: "pending" } }], {
      turnstileHostname: hostname,
    });
    const response = await handleRequest(makeRequest(), env, fetchImpl);

    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, "turnstile_failed");
    assert.equal(fetchImpl.turnstileCalls().length, 1);
    assert.equal(fetchImpl.emailOctopusCalls().length, 0);
  }
});

test("rejects a Turnstile response with no hostname field", async () => {
  const fetchImpl = mockFetch([{ status: 201, body: { status: "pending" } }], {
    turnstileHostname: null,
  });
  const response = await handleRequest(makeRequest(), env, fetchImpl);

  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "turnstile_failed");
  assert.equal(fetchImpl.emailOctopusCalls().length, 0);
});

test("honors the TURNSTILE_HOSTNAMES override", async () => {
  const fetchImpl = mockFetch([{ status: 201, body: { status: "pending" } }], {
    turnstileHostname: "localhost",
  });
  const response = await handleRequest(makeRequest(), {
    ...env,
    TURNSTILE_HOSTNAMES: "localhost",
  }, fetchImpl);

  assert.equal(response.status, 200);
  assert.equal((await response.json()).state, "confirmation_sent");
});

test("rejects a missing Turnstile token before verification", async () => {
  const fetchImpl = mockFetch([]);
  const response = await handleRequest(
    makeRequest({ ...validBody, turnstileToken: "" }),
    env,
    fetchImpl,
  );

  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "turnstile_failed");
  assert.equal(fetchImpl.calls.length, 0);
});

test("reports missing Turnstile configuration", async () => {
  const fetchImpl = mockFetch([]);
  const response = await handleRequest(
    makeRequest(),
    { ...env, TURNSTILE_SECRET_KEY: "" },
    fetchImpl,
  );

  assert.equal(response.status, 500);
  assert.equal((await response.json()).error, "not_configured");
  assert.equal(fetchImpl.calls.length, 0);
});

test("rate limiting uses the shared Workers binding across fresh module instances", async () => {
  const keys = [];
  let allowed = false;
  const limiter = {
    async limit({ key }) {
      keys.push(key);
      return { success: allowed };
    },
  };
  const rateLimitEnv = {
    ...env,
    DISABLE_RATE_LIMIT: "",
    RATE_LIMITER: limiter,
  };
  const request = () =>
    makeRequest(validBody, { headers: { "CF-Connecting-IP": "198.51.100.20" } });

  const firstFetch = mockFetch([]);
  const first = await handleRequest(request(), rateLimitEnv, firstFetch);
  assert.equal(first.status, 429);
  assert.equal(first.headers.get("Retry-After"), "60");
  assert.equal((await first.json()).error, "rate_limited");
  assert.equal(firstFetch.calls.length, 0);

  allowed = true;
  const allowedFetch = mockFetch([{ status: 201, body: { status: "pending" } }]);
  const second = await handleRequest(request(), rateLimitEnv, allowedFetch);
  assert.equal(second.status, 200);

  allowed = false;
  const freshModule = await import("../src/index.js?instance=fresh");
  const freshFetch = mockFetch([]);
  const third = await freshModule.handleRequest(request(), rateLimitEnv, freshFetch);
  assert.equal(third.status, 429);
  assert.equal(freshFetch.calls.length, 0);
  assert.deepEqual(keys, ["198.51.100.20", "198.51.100.20", "198.51.100.20"]);
});

test("rate limiting runs before reading or parsing the body", async () => {
  const limiter = {
    async limit() {
      return { success: false };
    },
  };
  const rateLimitEnv = {
    ...env,
    DISABLE_RATE_LIMIT: "",
    RATE_LIMITER: limiter,
  };
  let bodyRead = false;
  const baseRequest = makeRequest(validBody, {
    headers: { "Content-Length": "5000", "CF-Connecting-IP": "192.0.2.77" },
  });
  const request = new Proxy(baseRequest, {
    get(target, property, receiver) {
      if (property === "text" || property === "body") {
        bodyRead = true;
        return property === "text" ? async () => "{}" : null;
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const fetchImpl = mockFetch([]);
  const response = await handleRequest(request, rateLimitEnv, fetchImpl);
  assert.equal(response.status, 429);
  assert.equal((await response.json()).error, "rate_limited");
  assert.equal(response.headers.get("Retry-After"), "60");
  assert.equal(bodyRead, false);
  assert.equal(fetchImpl.calls.length, 0);

  const invalidFetch = mockFetch([]);
  const invalid = await handleRequest(
    makeRequest(validBody, {
      rawBody: "{not json",
      headers: { "CF-Connecting-IP": "192.0.2.78" },
    }),
    rateLimitEnv,
    invalidFetch,
  );
  assert.equal(invalid.status, 429);
  assert.equal((await invalid.json()).error, "rate_limited");
  assert.equal(invalidFetch.calls.length, 0);
});

test("in-memory fallback rate limit holds after many other IPs", () => {
  const now = 1_800_000_000_000;
  const blockedIp = "198.51.100.99";
  for (let i = 0; i <= 10; i += 1) {
    const limited = memoryRateLimited(blockedIp, now);
    assert.equal(limited, i >= 10);
  }
  for (let i = 0; i < 5001; i += 1) {
    assert.equal(memoryRateLimited(`203.0.113.${i}`, now), false);
  }
  assert.equal(memoryRateLimited(blockedIp, now + 1000), true);
  assert.equal(memoryRateLimited(blockedIp, now + 61_000), false);
});

test("in-memory fallback rate limit rejects after the limit without the binding", async () => {
  const rateLimitEnv = { ...env, DISABLE_RATE_LIMIT: "" };
  const ip = "192.0.2.55";
  const responses = Array.from({ length: 10 }, () => ({
    status: 201,
    body: { status: "pending" },
  }));
  for (let i = 0; i < 10; i += 1) {
    const fetchImpl = mockFetch(responses);
    const response = await handleRequest(
      makeRequest(validBody, { headers: { "CF-Connecting-IP": ip } }),
      rateLimitEnv,
      fetchImpl,
    );
    assert.equal(response.status, 200);
  }
  const blockedFetch = mockFetch([]);
  const blocked = await handleRequest(
    makeRequest(validBody, { headers: { "CF-Connecting-IP": ip } }),
    rateLimitEnv,
    blockedFetch,
  );
  assert.equal(blocked.status, 429);
  assert.equal(blockedFetch.calls.length, 0);
});

test("rate limit keys normalize IPv6 clients to their /64 prefix and leave IPv4 alone", async () => {
  const keys = [];
  const limiter = {
    async limit({ key }) {
      keys.push(key);
      return { success: true };
    },
  };
  const rateLimitEnv = {
    ...env,
    DISABLE_RATE_LIMIT: "",
    RATE_LIMITER: limiter,
  };
  const addresses = [
    "2001:db8:abcd:1::10",
    "2001:0db8:ABCD:0001:ffff:ffff:ffff:ffff",
    "2001:db8:abcd:2::10",
    "::ffff:198.51.100.7",
    "198.51.100.20",
    "198.51.100.21",
  ];
  for (const ip of addresses) {
    const response = await handleRequest(
      makeRequest(validBody, { headers: { "CF-Connecting-IP": ip } }),
      rateLimitEnv,
      mockFetch([{ status: 201, body: { status: "pending" } }]),
    );
    assert.equal(response.status, 200);
  }
  assert.deepEqual(keys, [
    "2001:db8:abcd:1::/64",
    "2001:db8:abcd:1::/64",
    "2001:db8:abcd:2::/64",
    "198.51.100.7",
    "198.51.100.20",
    "198.51.100.21",
  ]);
});

test("IPv6 addresses in the same /64 share one in-memory rate limit bucket", async () => {
  const rateLimitEnv = { ...env, DISABLE_RATE_LIMIT: "" };
  const addresses = [
    "2001:db8:8440:1::1",
    "2001:db8:8440:1::2",
    "2001:db8:8440:1:abcd::3",
  ];
  for (let i = 0; i < 10; i += 1) {
    const response = await handleRequest(
      makeRequest(validBody, {
        headers: { "CF-Connecting-IP": addresses[i % addresses.length] },
      }),
      rateLimitEnv,
      mockFetch([{ status: 201, body: { status: "pending" } }]),
    );
    assert.equal(response.status, 200);
  }

  const blocked = await handleRequest(
    makeRequest(validBody, {
      headers: { "CF-Connecting-IP": "2001:db8:8440:1::99" },
    }),
    rateLimitEnv,
    mockFetch([]),
  );
  assert.equal(blocked.status, 429);
  assert.equal((await blocked.json()).error, "rate_limited");

  const otherPrefix = await handleRequest(
    makeRequest(validBody, {
      headers: { "CF-Connecting-IP": "2001:db8:8440:2::1" },
    }),
    rateLimitEnv,
    mockFetch([{ status: 201, body: { status: "pending" } }]),
  );
  assert.equal(otherPrefix.status, 200);
});

test("IPv4 rate limit buckets are unaffected and remain per full address", () => {
  const now = 1_800_000_000_000;
  for (let i = 0; i < 10; i += 1) {
    assert.equal(memoryRateLimited("198.51.100.40", now), false);
  }
  assert.equal(memoryRateLimited("198.51.100.40", now), true);
  assert.equal(memoryRateLimited("198.51.100.41", now), false);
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

test("rejects arbitrary city text and HTML province when city_id is invalid", async () => {
  const fetchImpl = mockFetch([]);
  const response = await handleRequest(
    makeRequest({
      ...validBody,
      city_id: "You won $500, claim at https://evil.example/x",
      city: "You won $500, claim at https://evil.example/x",
      province: "<B>FREE</B>",
    }),
    env,
    fetchImpl,
  );

  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "invalid_city");
  assert.equal(fetchImpl.calls.length, 0);
});

test("requires city_id and ignores legacy city and province text", async () => {
  const missing = mockFetch([]);
  const missingResponse = await handleRequest(
    makeRequest({
      ...validBody,
      city_id: undefined,
      city: "Toronto",
      province: "ON",
    }),
    env,
    missing,
  );
  assert.equal(missingResponse.status, 400);
  assert.equal((await missingResponse.json()).error, "invalid_city");
  assert.equal(missing.calls.length, 0);

  const fetchImpl = mockFetch([{ status: 201, body: { status: "pending" } }]);
  const response = await handleRequest(
    makeRequest({
      ...validBody,
      city: "You won $500, claim at https://evil.example/x",
      province: "<B>FREE</B>",
    }),
    env,
    fetchImpl,
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.state, "confirmation_sent");
  const octopusCalls = fetchImpl.emailOctopusCalls();
  assert.equal(octopusCalls.length, 1);
  const sent = JSON.parse(octopusCalls[0].init.body);
  assert.equal(sent.fields.City, "Toronto");
  assert.equal(sent.fields.Province, "ON");
});

test("accepts any known city_id with the allowlisted City and Province", async () => {
  const fetchImpl = mockFetch([{ status: 201, body: { status: "pending" } }]);
  const response = await handleRequest(
    makeRequest({ ...validBody, city_id: "c-5882799" }),
    env,
    fetchImpl,
  );

  assert.equal(response.status, 200);
  const octopusCalls = fetchImpl.emailOctopusCalls();
  assert.equal(octopusCalls.length, 1);
  const sent = JSON.parse(octopusCalls[0].init.body);
  assert.equal(sent.fields.City, "Airdrie");
  assert.equal(sent.fields.Province, "AB");
});

test("rejects dates in years 0001 and 9999", async () => {
  for (const date of ["0001-01-01", "9999-12-31"]) {
    const fetchImpl = mockFetch([]);
    const response = await handleRequest(
      makeRequest({ ...validBody, springDate: date }),
      env,
      fetchImpl,
    );
    assert.equal(response.status, 400, `expected 400 for ${date}`);
    assert.equal((await response.json()).error, "invalid_date");
    assert.equal(fetchImpl.calls.length, 0);
  }
});

test("rejects reminder dates outside today to roughly 13 months", async () => {
  const futureYear = new Date().getUTCFullYear() + 3;
  for (const date of ["2020-01-01", `${futureYear}-01-01`]) {
    const fetchImpl = mockFetch([]);
    const response = await handleRequest(
      makeRequest({ ...validBody, fallDate: date }),
      env,
      fetchImpl,
    );
    assert.equal(response.status, 400, `expected 400 for ${date}`);
    assert.equal((await response.json()).error, "invalid_date");
    assert.equal(fetchImpl.calls.length, 0);
  }
});

test("worker location allowlist stays in sync with locations.csv", async () => {
  const { LOCATIONS } = await import("../src/locations.js");
  const csv = await readFile(
    new URL("../../backend/data/locations.csv", import.meta.url),
    "utf8",
  );
  const rows = csv.trim().split(/\r?\n/).slice(1);
  const parseRow = (line) => {
    const fields = [];
    let current = "";
    let quoted = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else if (ch === '"') {
          quoted = false;
        } else {
          current += ch;
        }
      } else if (ch === '"') {
        quoted = true;
      } else if (ch === ",") {
        fields.push(current);
        current = "";
      } else {
        current += ch;
      }
    }
    fields.push(current);
    return fields;
  };
  const expected = new Map(
    rows.map((row) => {
      const [id, city, province] = parseRow(row);
      return [id, [city, province.toUpperCase()]];
    }),
  );

  assert.equal(Object.keys(LOCATIONS).length, expected.size);
  for (const [id, [city, province]] of expected) {
    assert.deepEqual(LOCATIONS[id], [city, province], id);
  }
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

test("rejects localhost origins by default", async () => {
  const fetchImpl = mockFetch([]);
  const response = await handleRequest(
    makeRequest(validBody, { origin: "http://localhost:5173" }),
    { ...env, ALLOWED_ORIGINS: "" },
    fetchImpl,
  );
  assert.equal(response.status, 403);
  assert.equal(fetchImpl.calls.length, 0);
});

test("allows localhost origins only when explicitly configured for local dev", async () => {
  const fetchImpl = mockFetch([{ status: 201, body: { status: "pending" } }], {
    turnstileHostname: "localhost",
  });
  const response = await handleRequest(
    makeRequest(validBody, { origin: "http://localhost:5173" }),
    {
      ...env,
      ALLOWED_ORIGINS:
        "https://tireswap.app,https://www.tireswap.app,http://localhost:5173,http://localhost:4173",
      TURNSTILE_HOSTNAMES: "localhost",
    },
    fetchImpl,
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "http://localhost:5173");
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

test("rejects an oversized Content-Length before reading the body", async () => {
  let bodyRead = false;
  const baseRequest = makeRequest(validBody, {
    headers: { "Content-Length": "5000" },
  });
  const request = new Proxy(baseRequest, {
    get(target, property, receiver) {
      if (property === "text" || property === "body") {
        bodyRead = true;
        return property === "text" ? async () => "{}" : null;
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const fetchImpl = mockFetch([]);
  const response = await handleRequest(request, env, fetchImpl);

  assert.equal(response.status, 413);
  assert.equal((await response.json()).error, "request_too_large");
  assert.equal(bodyRead, false);
  assert.equal(fetchImpl.calls.length, 0);
});

test("keeps the post-read size check when Content-Length is missing", async () => {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("x".repeat(5000)));
      controller.close();
    },
  });
  const request = makeRequest(validBody, {
    rawBody: stream,
    duplex: "half",
  });
  assert.equal(request.headers.get("Content-Length"), null);
  const fetchImpl = mockFetch([]);
  const response = await handleRequest(request, env, fetchImpl);

  assert.equal(response.status, 413);
  assert.equal(fetchImpl.calls.length, 0);
});

test("enforces MAX_BODY_BYTES while streaming and cancels an oversized body with no Content-Length", async () => {
  let chunksServed = 0;
  let cancelled = false;
  const chunk = new Uint8Array(1024);
  const stream = new ReadableStream({
    pull(controller) {
      chunksServed += 1;
      if (chunksServed > 20) {
        controller.error(new Error("stream read past the limit"));
        return;
      }
      controller.enqueue(chunk);
    },
    cancel() {
      cancelled = true;
    },
  });
  const request = makeRequest(validBody, { rawBody: stream, duplex: "half" });
  assert.equal(request.headers.get("Content-Length"), null);
  const fetchImpl = mockFetch([]);
  const response = await handleRequest(request, env, fetchImpl);

  assert.equal(response.status, 413);
  assert.equal((await response.json()).error, "request_too_large");
  assert.equal(cancelled, true);
  assert.ok(chunksServed <= 8, `expected early cancellation, served ${chunksServed} chunks`);
  assert.equal(fetchImpl.calls.length, 0);
});

test("rejects POST requests with no body or an empty body as invalid_json", async () => {
  const noBody = new Request("https://api.tireswap.app/subscribe", {
    method: "POST",
    headers: { Origin: "https://tireswap.app", "Content-Type": "application/json" },
  });
  const emptyBody = makeRequest(validBody, { rawBody: "" });
  for (const request of [noBody, emptyBody]) {
    const fetchImpl = mockFetch([]);
    const response = await handleRequest(request, env, fetchImpl);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, "invalid_json");
    assert.equal(fetchImpl.calls.length, 0);
  }
});

test("falls back to request.text when the body stream is unavailable", async () => {
  const makeFallbackRequest = (text) => {
    const baseRequest = makeRequest();
    return new Proxy(baseRequest, {
      get(target, property, receiver) {
        if (property === "body") {
          return null;
        }
        if (property === "text") {
          return async () => text;
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };

  const oversizedFetch = mockFetch([]);
  const oversized = await handleRequest(
    makeFallbackRequest("x".repeat(5000)),
    env,
    oversizedFetch,
  );
  assert.equal(oversized.status, 413);
  assert.equal((await oversized.json()).error, "request_too_large");
  assert.equal(oversizedFetch.calls.length, 0);

  const validFetch = mockFetch([{ status: 201, body: { status: "pending" } }]);
  const valid = await handleRequest(
    makeFallbackRequest(JSON.stringify(validBody)),
    env,
    validFetch,
  );
  assert.equal(valid.status, 200);
  assert.equal((await valid.json()).state, "confirmation_sent");
});

test("daily signup cap admits signups up to the cap, then rejects with Retry-After and one alert", async () => {
  const namespace = makeFakeCapNamespace();
  const capEnv = {
    ...env,
    DAILY_SIGNUP_CAP: "2",
    SIGNUP_CAP: namespace,
    SIGNUP_ALERT_WEBHOOK_URL: ALERT_WEBHOOK_URL,
  };
  for (let i = 0; i < 2; i += 1) {
    const fetchImpl = mockFetch([{ status: 201, body: { status: "pending" } }]);
    const response = await handleRequest(makeRequest(), capEnv, fetchImpl);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).state, "confirmation_sent");
  }
  assert.equal(namespace.state().count, 2);
  assert.equal(namespace.state().day, utcDay());

  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args.join(" "));
  try {
    const overFetch = mockFetch([{ status: 201, body: { status: "pending" } }]);
    const over = await handleRequest(makeRequest(), capEnv, overFetch);
    assert.equal(over.status, 429);
    assert.equal(over.headers.get("Access-Control-Allow-Origin"), "https://tireswap.app");
    const retryAfter = over.headers.get("Retry-After");
    assert.match(retryAfter ?? "", /^\d+$/);
    assert.ok(Number(retryAfter) >= 1 && Number(retryAfter) <= 86400);
    assert.equal((await over.json()).error, "daily_cap_reached");
    assert.equal(overFetch.turnstileCalls().length, 1);
    assert.equal(overFetch.emailOctopusCalls().length, 0);
    assert.equal(namespace.state().count, 2);
    assert.ok(
      errors.some((line) => line.includes("signup_daily_cap_reached") && line.includes("cap=2")),
      `expected cap alert log, got: ${JSON.stringify(errors)}`,
    );

    const alerts = overFetch.alertCalls();
    assert.equal(alerts.length, 1);
    const payload = JSON.parse(alerts[0].init.body);
    assert.equal(payload.event, "signup_daily_cap_reached");
    assert.equal(payload.date, utcDay());
    assert.equal(payload.count, 2);
    assert.equal(payload.cap, 2);

    // The alert fires once per day: a second capped request neither logs the
    // alert line again nor posts the webhook again.
    const secondFetch = mockFetch([]);
    const second = await handleRequest(makeRequest(), capEnv, secondFetch);
    assert.equal(second.status, 429);
    assert.equal((await second.json()).error, "daily_cap_reached");
    assert.equal(secondFetch.alertCalls().length, 0);
    assert.equal(errors.filter((line) => line.includes("signup_daily_cap_reached")).length, 1);
  } finally {
    console.error = originalError;
  }
});

test("daily signup cap holds under concurrent signups", async () => {
  const namespace = makeFakeCapNamespace();
  const capEnv = {
    ...env,
    DAILY_SIGNUP_CAP: "200",
    SIGNUP_CAP: namespace,
    SIGNUP_ALERT_WEBHOOK_URL: ALERT_WEBHOOK_URL,
  };
  let emailCalls = 0;
  let alertCalls = 0;
  const sharedFetch = async (url) => {
    const href = String(url);
    if (href === TURNSTILE_URL) {
      return new Response(JSON.stringify({ success: true, hostname: "tireswap.app" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (href.startsWith("https://api.emailoctopus.com")) {
      emailCalls += 1;
      return new Response(JSON.stringify({ status: "pending" }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    }
    if (href === ALERT_WEBHOOK_URL) {
      alertCalls += 1;
      return new Response("ok", { status: 200 });
    }
    throw new Error(`unexpected fetch ${href}`);
  };

  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args.join(" "));
  try {
    const responses = await Promise.all(
      Array.from({ length: 1000 }, () => handleRequest(makeRequest(), capEnv, sharedFetch)),
    );
    const ok = responses.filter((response) => response.status === 200).length;
    const capped = responses.filter((response) => response.status === 429).length;
    assert.equal(ok, 200);
    assert.equal(capped, 800);
    assert.equal(emailCalls, 200);
    assert.equal(alertCalls, 1);
    assert.equal(namespace.state().count, 200);
    assert.equal(
      errors.filter((line) => line.includes("signup_daily_cap_reached")).length,
      1,
    );
  } finally {
    console.error = originalError;
  }
});

test("daily signup cap is skipped when the SIGNUP_CAP binding is absent", async () => {
  const capEnv = { ...env, DAILY_SIGNUP_CAP: "1" };
  for (let i = 0; i < 2; i += 1) {
    const fetchImpl = mockFetch([{ status: 201, body: { status: "pending" } }]);
    const response = await handleRequest(makeRequest(), capEnv, fetchImpl);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).state, "confirmation_sent");
  }
});

test("daily signup cap only counts valid confirmation requests", async () => {
  const namespace = makeFakeCapNamespace();
  const capEnv = { ...env, DAILY_SIGNUP_CAP: "1", SIGNUP_CAP: namespace };
  const cases = [
    [{ ...validBody, website: "https://spam.test" }, 200],
    [{ ...validBody, email: "nope" }, 400],
    [{ ...validBody, city_id: "nope" }, 400],
    [{ ...validBody, springDate: null, fallDate: null }, 400],
    [{ ...validBody, consent: false }, 400],
    [{ ...validBody, turnstileToken: "" }, 400],
  ];
  for (const [body, expectedStatus] of cases) {
    const response = await handleRequest(makeRequest(body), capEnv, mockFetch([]));
    assert.equal(response.status, expectedStatus);
  }
  const failedTurnstile = await handleRequest(
    makeRequest(),
    capEnv,
    mockFetch([], { turnstileSuccess: false }),
  );
  assert.equal(failedTurnstile.status, 400);
  assert.equal((await failedTurnstile.json()).error, "turnstile_failed");

  const token = await signUpdateToken("driver@example.com", env.UPDATE_TOKEN_SECRET);
  const updateFetch = mockFetch([
    {
      status: 200,
      body: {
        email_address: "driver@example.com",
        status: "subscribed",
        fields: { City: "Toronto", Province: "ON" },
      },
    },
  ]);
  const update = await handleRequest(
    makeRequest({ token }, { path: "/update/lookup" }),
    capEnv,
    updateFetch,
  );
  assert.equal(update.status, 200);
  assert.equal(namespace.state(), undefined);

  const validFetch = mockFetch([{ status: 201, body: { status: "pending" } }]);
  const valid = await handleRequest(makeRequest(), capEnv, validFetch);
  assert.equal(valid.status, 200);
  assert.equal(namespace.state().count, 1);
});

test("duplicate signups (EmailOctopus 409) do not count against the daily cap", async () => {
  const namespace = makeFakeCapNamespace();
  const capEnv = { ...env, DAILY_SIGNUP_CAP: "1", SIGNUP_CAP: namespace };
  for (let i = 0; i < 200; i += 1) {
    const fetchImpl = mockFetch([{ status: 409, body: { error: { code: "MEMBER_EXISTS" } } }]);
    const response = await handleRequest(makeRequest(), capEnv, fetchImpl);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).state, "confirmation_sent");
    assert.equal(namespace.state().count, 0);
  }

  const freshFetch = mockFetch([{ status: 201, body: { status: "pending" } }]);
  const fresh = await handleRequest(
    makeRequest({ ...validBody, email: "new.visitor@example.com" }),
    capEnv,
    freshFetch,
  );
  assert.equal(fresh.status, 200);
  assert.equal((await fresh.json()).state, "confirmation_sent");
  assert.equal(freshFetch.emailOctopusCalls().length, 1);
  assert.equal(namespace.state().count, 1);
});

test("failed EmailOctopus requests do not count against the daily cap", async () => {
  const namespace = makeFakeCapNamespace();
  const capEnv = { ...env, DAILY_SIGNUP_CAP: "1", SIGNUP_CAP: namespace };
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args.join(" "));
  try {
    for (let i = 0; i < 5; i += 1) {
      const fetchImpl = mockFetch([{ status: 500, body: {} }]);
      const response = await handleRequest(
        makeRequest({ ...validBody, email: `fail${i}@example.com` }),
        capEnv,
        fetchImpl,
      );
      assert.equal(response.status, 502);
      assert.equal((await response.json()).error, "email_service_unavailable");
      assert.equal(namespace.state().count, 0);
    }
  } finally {
    console.error = originalError;
  }

  const freshFetch = mockFetch([{ status: 201, body: { status: "pending" } }]);
  const fresh = await handleRequest(makeRequest(), capEnv, freshFetch);
  assert.equal(fresh.status, 200);
  assert.equal((await fresh.json()).state, "confirmation_sent");
  assert.equal(namespace.state().count, 1);
});

test("daily signup cap fails open and logs when the Durable Object errors", async () => {
  const namespace = {
    idFromName: (name) => String(name),
    get: () => ({
      async fetch() {
        throw new Error("durable object unavailable");
      },
    }),
  };
  const capEnv = { ...env, DAILY_SIGNUP_CAP: "1", SIGNUP_CAP: namespace };
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args.join(" "));
  try {
    const fetchImpl = mockFetch([{ status: 201, body: { status: "pending" } }]);
    const response = await handleRequest(makeRequest(), capEnv, fetchImpl);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).state, "confirmation_sent");
    assert.equal(fetchImpl.emailOctopusCalls().length, 1);
    assert.ok(errors.some((line) => line.includes("signup_cap_unavailable")));
  } finally {
    console.error = originalError;
  }
});

test("daily cap alert only logs when no webhook is configured", async () => {
  const namespace = makeFakeCapNamespace();
  const capEnv = { ...env, DAILY_SIGNUP_CAP: "0", SIGNUP_CAP: namespace };
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args.join(" "));
  try {
    const fetchImpl = mockFetch([]);
    const response = await handleRequest(makeRequest(), capEnv, fetchImpl);
    assert.equal(response.status, 429);
    assert.equal((await response.json()).error, "daily_cap_reached");
    assert.equal(fetchImpl.emailOctopusCalls().length, 0);
    assert.equal(fetchImpl.alertCalls().length, 0);
    assert.equal(fetchImpl.calls.length, 1);
    assert.ok(errors.some((line) => line.includes("signup_daily_cap_reached")));
  } finally {
    console.error = originalError;
  }
});

test("daily cap alert webhook failure is logged without failing the capped response", async () => {
  const namespace = makeFakeCapNamespace();
  const capEnv = {
    ...env,
    DAILY_SIGNUP_CAP: "0",
    SIGNUP_CAP: namespace,
    SIGNUP_ALERT_WEBHOOK_URL: ALERT_WEBHOOK_URL,
  };
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args.join(" "));
  try {
    const fetchImpl = async (url) => {
      const href = String(url);
      if (href === TURNSTILE_URL) {
        return new Response(JSON.stringify({ success: true, hostname: "tireswap.app" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (href === ALERT_WEBHOOK_URL) {
        return new Response("nope", { status: 500 });
      }
      throw new Error(`unexpected fetch ${href}`);
    };
    const response = await handleRequest(makeRequest(), capEnv, fetchImpl);
    assert.equal(response.status, 429);
    assert.equal((await response.json()).error, "daily_cap_reached");
    assert.ok(errors.some((line) => line.includes("signup_cap_alert_failed")));
  } finally {
    console.error = originalError;
  }
});

test("signup cap Durable Object resets the counter when the UTC day changes and rejects bad requests", async () => {
  const namespace = makeFakeCapNamespace();
  const stub = namespace.get("daily-signup-cap");
  const post = (path, body) =>
    stub.fetch(
      new Request(`https://signup-cap.internal/${path}`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
    );
  const reserve = (day, cap) => post("reserve", { day, cap }).then((r) => r.json());
  const release = (day) => post("release", { day }).then((r) => r.json());

  assert.deepEqual(await reserve("2026-12-21", 1), {
    allowed: true,
    count: 1,
    cap: 1,
    notify: false,
  });
  const blocked = await reserve("2026-12-21", 1);
  assert.deepEqual(blocked, { allowed: false, count: 1, cap: 1, notify: true });
  assert.equal((await reserve("2026-12-21", 1)).notify, false);

  assert.equal((await release("2026-12-21")).count, 0);
  assert.equal((await release("2026-12-21")).count, 0);
  assert.equal((await reserve("2026-12-21", 1)).allowed, true);

  // A new UTC day starts the count over, and a late release for the old day
  // does not touch the new day's count.
  assert.deepEqual(await reserve("2026-12-22", 1), {
    allowed: true,
    count: 1,
    cap: 1,
    notify: false,
  });
  assert.equal((await release("2026-12-21")).count, 0);
  assert.equal(namespace.state().day, "2026-12-22");
  assert.equal(namespace.state().count, 1);

  const badDay = await post("reserve", { day: "2026-02-30", cap: 1 });
  assert.equal(badDay.status, 400);
  const badCap = await post("reserve", { day: "2026-12-22", cap: -1 });
  assert.equal(badCap.status, 400);
  const getRes = await stub.fetch(
    new Request("https://signup-cap.internal/reserve", { method: "GET" }),
  );
  assert.equal(getRes.status, 405);
  const notFound = await post("nope", {});
  assert.equal(notFound.status, 404);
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
  const octopusCalls = fetchImpl.emailOctopusCalls();
  assert.equal(octopusCalls.length, 2);
  assert.equal(octopusCalls[0].url, "https://api.emailoctopus.com/lists");
  assert.equal(octopusCalls[0].init.method, "GET");
  assert.equal(octopusCalls[1].url, "https://api.emailoctopus.com/lists/auto-list/contacts");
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

test("update lookup returns the current fields for a signed token", async () => {
  const token = await signUpdateToken("driver@example.com", env.UPDATE_TOKEN_SECRET);
  const fetchImpl = mockFetch([
    {
      status: 200,
      body: {
        id: "contact-1",
        email_address: "driver@example.com",
        status: "subscribed",
        fields: {
          City: "Ottawa",
          Province: "ON",
          SpringDate: "2027-04-20",
          FallDate: "2027-10-25",
          SignupSource: "results",
          NewsOffers: "",
        },
      },
    },
  ]);
  const response = await handleRequest(
    makeRequest({ token }, { path: "/update/lookup" }),
    env,
    fetchImpl,
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(body, {
    ok: true,
    email: "driver@example.com",
    city: "Ottawa",
    province: "ON",
    cityId: "c-6094817",
    springDate: "2027-04-20",
    fallDate: "2027-10-25",
  });
  const octopusCalls = fetchImpl.emailOctopusCalls();
  assert.equal(octopusCalls.length, 1);
  assert.equal(
    octopusCalls[0].url,
    `https://api.emailoctopus.com/lists/list-1/contacts/${md5Hex("driver@example.com")}`,
  );
  assert.equal(octopusCalls[0].init.method, "GET");
  assert.equal(fetchImpl.turnstileCalls().length, 0);
});

test("update save writes new city and dates without changing status or re-confirming", async () => {
  const token = await signUpdateToken("driver@example.com", env.UPDATE_TOKEN_SECRET);
  const fetchImpl = mockFetch([
    {
      status: 200,
      body: {
        id: "contact-1",
        email_address: "driver@example.com",
        status: "subscribed",
        fields: {
          City: "Toronto",
          Province: "ON",
          SpringDate: "2027-04-25",
          FallDate: "2027-10-29",
          SignupSource: "results",
          NewsOffers: "",
        },
      },
    },
    { status: 200, body: { id: "contact-1", status: "subscribed" } },
  ]);
  const response = await handleRequest(
    makeRequest(
      {
        token,
        email: "attacker@example.com",
        city: "You won $500",
        province: "<B>FREE</B>",
        city_id: "c-6173331",
        springDate: "2027-04-10",
        fallDate: "2027-10-20",
      },
      { path: "/update" },
    ),
    env,
    fetchImpl,
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(body, { ok: true, state: "updated" });
  const octopusCalls = fetchImpl.emailOctopusCalls();
  assert.equal(octopusCalls.length, 2);
  const contactUrl = `https://api.emailoctopus.com/lists/list-1/contacts/${md5Hex("driver@example.com")}`;
  assert.equal(octopusCalls[0].url, contactUrl);
  assert.equal(octopusCalls[0].init.method, "GET");
  assert.equal(octopusCalls[1].url, contactUrl);
  assert.equal(octopusCalls[1].init.method, "PUT");
  const sent = JSON.parse(octopusCalls[1].init.body);
  assert.deepEqual(sent, {
    fields: {
      City: "Vancouver",
      Province: "BC",
      SpringDate: "2027-04-10",
      FallDate: "2027-10-20",
    },
  });
  assert.equal("status" in sent, false);
  assert.equal("email_address" in sent, false);
  assert.equal(
    fetchImpl.calls.some(
      (call) => call.init && call.init.method === "POST" && call.url.includes("/contacts"),
    ),
    false,
  );
});

test("update accepts a token issued for a different case and clears an omitted date", async () => {
  const token = await signUpdateToken("Driver@Example.com", env.UPDATE_TOKEN_SECRET);
  const fetchImpl = mockFetch([
    {
      status: 200,
      body: {
        email_address: "Driver@Example.com",
        status: "subscribed",
        fields: { City: "Toronto", Province: "ON" },
      },
    },
    { status: 200, body: {} },
  ]);
  const response = await handleRequest(
    makeRequest(
      {
        token,
        city_id: "c-6324729",
        springDate: null,
        fallDate: "2027-10-15",
      },
      { path: "/update" },
    ),
    env,
    fetchImpl,
  );

  assert.equal(response.status, 200);
  const sent = JSON.parse(fetchImpl.emailOctopusCalls()[1].init.body);
  assert.deepEqual(sent.fields, {
    City: "Halifax",
    Province: "NS",
    SpringDate: null,
    FallDate: "2027-10-15",
  });
});

test("update tokens are v2 contact-id tokens that do not contain the email", async () => {
  const email = "driver@example.com";
  const token = await signUpdateToken(email, env.UPDATE_TOKEN_SECRET);
  const contactId = md5Hex(email);
  assert.match(token, /^v2\.[0-9a-f]{32}\.[A-Za-z0-9_-]+$/);
  assert.equal(token.split(".")[1], contactId);
  assert.equal(token.includes(email), false);
  assert.equal(token.includes("driver"), false);
  assert.equal(token.includes("example.com"), false);
  assert.equal(
    token.includes(btoa(email).replace(/=+$/, "")),
    false,
  );
  assert.equal(await verifyUpdateToken(token, env.UPDATE_TOKEN_SECRET), contactId);
  assert.equal(await verifyUpdateToken(token, "wrong-secret"), null);
  assert.equal(await verifyUpdateToken(token, ""), null);
  assert.equal(
    await signUpdateToken(" Driver@Example.com ", env.UPDATE_TOKEN_SECRET),
    token,
  );
});

test("update lookup reads the email address from the contact response", async () => {
  const token = await signUpdateToken("driver@example.com", env.UPDATE_TOKEN_SECRET);
  const contactId = md5Hex("driver@example.com");
  const fetchImpl = mockFetch([
    {
      status: 200,
      body: {
        id: contactId,
        email_address: "Driver@Example.com",
        status: "subscribed",
        fields: { City: "Ottawa", Province: "ON" },
      },
    },
  ]);
  const response = await handleRequest(
    makeRequest({ token }, { path: "/update/lookup" }),
    env,
    fetchImpl,
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.email, "driver@example.com");
  const contactUrl = `https://api.emailoctopus.com/lists/list-1/contacts/${contactId}`;
  assert.equal(fetchImpl.emailOctopusCalls()[0].url, contactUrl);
  assert.equal(contactUrl.includes("driver@example.com"), false);
});

test("update rejects a contact whose email address does not match the token contact id", async () => {
  const token = await signUpdateToken("driver@example.com", env.UPDATE_TOKEN_SECRET);
  const fetchImpl = mockFetch([
    {
      status: 200,
      body: {
        email_address: "victim@example.com",
        status: "subscribed",
        fields: { City: "Ottawa", Province: "ON" },
      },
    },
  ]);
  const response = await handleRequest(
    makeRequest({ token }, { path: "/update/lookup" }),
    env,
    fetchImpl,
  );

  assert.equal(response.status, 502);
  assert.equal((await response.json()).error, "email_service_unavailable");
});

test("rejects forged, tampered, and legacy v1 update tokens before calling EmailOctopus", async () => {
  const valid = await signUpdateToken("driver@example.com", env.UPDATE_TOKEN_SECRET);
  const [, , mac] = valid.split(".");
  const tamperedPayload = `v2.${md5Hex("victim@example.com")}.${mac}`;
  const legacyEmail = btoa("driver@example.com")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  const legacyV1 = `v1.${legacyEmail}.${mac}`;
  for (const token of [
    "not-a-token",
    `${valid}x`,
    tamperedPayload,
    legacyV1,
    `v2.${md5Hex("driver@example.com").toUpperCase()}.${mac}`,
    `v2.${md5Hex("driver@example.com")}`,
    await signUpdateToken("driver@example.com", "wrong-secret"),
  ]) {
    const fetchImpl = mockFetch([]);
    const response = await handleRequest(
      makeRequest({ token }, { path: "/update/lookup" }),
      env,
      fetchImpl,
    );
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, "invalid_token");
    assert.equal(fetchImpl.calls.length, 0);
  }
});

test("update does not mutate an unsubscribed contact", async () => {
  const token = await signUpdateToken("driver@example.com", env.UPDATE_TOKEN_SECRET);
  const fetchImpl = mockFetch([
    {
      status: 200,
      body: { status: "unsubscribed", fields: { City: "Toronto", Province: "ON" } },
    },
  ]);
  const response = await handleRequest(
    makeRequest(
      {
        token,
        city_id: "c-5913490",
        springDate: "2027-04-20",
        fallDate: "2027-10-20",
      },
      { path: "/update" },
    ),
    env,
    fetchImpl,
  );

  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "not_subscribed");
  assert.equal(fetchImpl.emailOctopusCalls().length, 1);
  assert.equal(
    fetchImpl.calls.some((call) => call.init && call.init.method === "PUT"),
    false,
  );
});

test("update rejects pending contacts and missing contacts", async () => {
  const token = await signUpdateToken("driver@example.com", env.UPDATE_TOKEN_SECRET);
  const pendingFetch = mockFetch([{ status: 200, body: { status: "pending", fields: {} } }]);
  const pending = await handleRequest(
    makeRequest({ token }, { path: "/update/lookup" }),
    env,
    pendingFetch,
  );
  assert.equal(pending.status, 409);
  assert.equal((await pending.json()).error, "not_subscribed");

  const missingFetch = mockFetch([{ status: 404, body: {} }]);
  const missing = await handleRequest(
    makeRequest({ token }, { path: "/update/lookup" }),
    env,
    missingFetch,
  );
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error, "subscriber_not_found");
});

test("update validates new city, dates, and token configuration", async () => {
  const token = await signUpdateToken("driver@example.com", env.UPDATE_TOKEN_SECRET);
  const cases = [
    [{ token, city: "", province: "ON", springDate: "2027-04-25", fallDate: null }, "invalid_city"],
    [{ token, city: "Toronto", province: "ON", city_id: "not-a-place", springDate: "2027-04-25", fallDate: null }, "invalid_city"],
    [{ token, city_id: "c-6167865", springDate: "2027-02-30", fallDate: null }, "invalid_date"],
    [{ token, city_id: "c-6167865", springDate: "0001-01-01", fallDate: null }, "invalid_date"],
    [{ token, city_id: "c-6167865", springDate: "2035-01-01", fallDate: null }, "invalid_date"],
    [{ token, city_id: "c-6167865", springDate: null, fallDate: null }, "no_dates"],
  ];
  for (const [body, error] of cases) {
    const fetchImpl = mockFetch([]);
    const response = await handleRequest(
      makeRequest(body, { path: "/update" }),
      env,
      fetchImpl,
    );
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, error);
    assert.equal(fetchImpl.calls.length, 0);
  }

  const missingSecretFetch = mockFetch([]);
  const missingSecret = await handleRequest(
    makeRequest({ token }, { path: "/update/lookup" }),
    { ...env, UPDATE_TOKEN_SECRET: "" },
    missingSecretFetch,
  );
  assert.equal(missingSecret.status, 500);
  assert.equal((await missingSecret.json()).error, "not_configured");
  assert.equal(missingSecretFetch.calls.length, 0);

  const emptyToken = await handleRequest(
    makeRequest({ token: "" }, { path: "/update/lookup" }),
    env,
    mockFetch([]),
  );
  assert.equal(emptyToken.status, 400);
  assert.equal((await emptyToken.json()).error, "invalid_token");
});

test("public subscribe still returns confirmation_sent and stores no token when the update secret is absent", async () => {
  const fetchImpl = mockFetch([{ status: 201, body: { status: "pending" } }]);
  const response = await handleRequest(
    makeRequest(),
    { ...env, UPDATE_TOKEN_SECRET: "" },
    fetchImpl,
  );

  assert.equal(response.status, 200);
  assert.equal((await response.json()).state, "confirmation_sent");
  const sent = JSON.parse(fetchImpl.emailOctopusCalls()[0].init.body);
  assert.equal("UpdateToken" in sent.fields, false);
});

test("wrangler config disables workers_dev, removes localhost origins, and binds rate limiting and the signup cap Durable Object", async () => {
  const config = await readFile(new URL("../wrangler.toml", import.meta.url), "utf8");
  assert.match(config, /^workers_dev\s*=\s*false$/m);
  assert.match(config, /^\[\[ratelimits\]\]$/m);
  assert.match(config, /^name\s*=\s*"RATE_LIMITER"$/m);
  assert.match(config, /^\[\[durable_objects\.bindings\]\]$/m);
  assert.match(config, /^name\s*=\s*"SIGNUP_CAP"$/m);
  assert.match(config, /^class_name\s*=\s*"SignupCap"$/m);
  assert.match(config, /^\[\[migrations\]\]$/m);
  assert.match(config, /^new_sqlite_classes\s*=\s*\["SignupCap"\]$/m);
  assert.match(config, /^DAILY_SIGNUP_CAP\s*=\s*"1000"$/m);
  assert.doesNotMatch(config, /kv_namespaces/);
  assert.doesNotMatch(config, /localhost/);
  const allowedLine = config
    .split("\n")
    .find((line) => line.trim().startsWith("ALLOWED_ORIGINS"));
  assert.ok(allowedLine);
  assert.equal(
    allowedLine.replace(/^.*=\s*"/, "").replace(/"$/, ""),
    "https://tireswap.app,https://www.tireswap.app",
  );
});

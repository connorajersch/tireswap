// Durable Object holding the daily signup counter for reminder signups.
//
// Every Worker instance talks to one object (named "daily-signup-cap"), so
// reserve and release calls are serialized instead of racing a read-modify-write
// like the previous Workers KV counter. State lives in Durable Object storage
// under a single key that resets when the UTC day changes, so no cleanup is
// needed. The class has no workerd-only imports: it uses the constructor
// (state) form and can be re-exported from the Worker entrypoint and
// instantiated with a fake storage in node --test.
//
// Protocol (JSON over fetch, called by the Worker):
//   POST /reserve {day, cap} -> {allowed, count, cap, notify}
//   POST /release {day}      -> {count}
//
// `reserve` increments and allows only if the day's count is below the cap.
// `notify` is true only on the first refusal of the day, so the Worker sends
// one alert per day instead of one per capped request. The Worker releases the
// slot when the signup does not create a new contact (duplicate 409 or an
// EmailOctopus failure), so only new contacts count against the cap.

const STATE_KEY = "state";
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_CAP = 1_000_000;

export class SignupCap {
  constructor(state) {
    this.state = state;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (request.method !== "POST") {
      return jsonResponse({ error: "method_not_allowed" }, 405);
    }
    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "invalid_request" }, 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return jsonResponse({ error: "invalid_request" }, 400);
    }
    if (path === "/reserve") {
      return this.reserve(body);
    }
    if (path === "/release") {
      return this.release(body);
    }
    return jsonResponse({ error: "not_found" }, 404);
  }

  async reserve(body) {
    const day = parseDay(body.day);
    const cap = parseCap(body.cap);
    if (!day || cap === null) {
      return jsonResponse({ error: "invalid_request" }, 400);
    }
    return this.state.storage.transaction(async (txn) => {
      let state = normalizeState(await txn.get(STATE_KEY));
      if (state.day !== day) {
        state = { day, count: 0, alerted: false };
      }
      if (state.count >= cap) {
        const notify = !state.alerted;
        if (notify) {
          state.alerted = true;
          await txn.put(STATE_KEY, state);
        }
        return jsonResponse({ allowed: false, count: state.count, cap, notify });
      }
      state.count += 1;
      await txn.put(STATE_KEY, state);
      return jsonResponse({ allowed: true, count: state.count, cap, notify: false });
    });
  }

  async release(body) {
    const day = parseDay(body.day);
    if (!day) {
      return jsonResponse({ error: "invalid_request" }, 400);
    }
    return this.state.storage.transaction(async (txn) => {
      const state = normalizeState(await txn.get(STATE_KEY));
      if (state.day !== day || state.count <= 0) {
        return jsonResponse({ count: state.day === day ? state.count : 0 });
      }
      state.count -= 1;
      await txn.put(STATE_KEY, state);
      return jsonResponse({ count: state.count });
    });
  }
}

function normalizeState(value) {
  if (!value || typeof value !== "object") {
    return { day: "", count: 0, alerted: false };
  }
  const day = parseDay(value.day) || "";
  const count =
    typeof value.count === "number" && Number.isInteger(value.count) && value.count >= 0
      ? value.count
      : 0;
  return { day, count, alerted: value.alerted === true };
}

function parseDay(value) {
  if (typeof value !== "string" || !DAY_RE.test(value)) {
    return null;
  }
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    return null;
  }
  return value;
}

function parseCap(value) {
  const raw = typeof value === "number" ? String(value) : value;
  if (typeof raw !== "string" || !/^\d+$/.test(raw.trim())) {
    return null;
  }
  const cap = Number(raw.trim());
  if (!Number.isSafeInteger(cap) || cap < 0 || cap > MAX_CAP) {
    return null;
  }
  return cap;
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

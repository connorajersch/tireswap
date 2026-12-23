# TireSwap reminders Worker

Cloudflare Worker that accepts email reminder signups from `tireswap.app` and creates pending contacts in EmailOctopus. EmailOctopus sends the double opt-in confirmation; only confirmed contacts receive the signup confirmed email and the reminder automations. Requests are protected by Cloudflare Turnstile and a Workers rate limiting binding.

## Setup

1. Install dependencies:

   ```bash
   cd worker
   npm install
   ```

2. Authenticate Wrangler with the Cloudflare account that owns `tireswap.app`:

   ```bash
   npx wrangler login
   ```

3. Create a Turnstile widget in the Cloudflare dashboard for `tireswap.app` (add `www.tireswap.app` as an allowed hostname if needed). Store the secret key as a Worker secret:

   ```bash
   npx wrangler secret put TURNSTILE_SECRET_KEY
   ```

   The Worker verifies that the `hostname` returned by Turnstile matches the widget's
   allowed domains. It defaults to `tireswap.app` and `www.tireswap.app`; override the
   comma-separated allowlist with `TURNSTILE_HOSTNAMES` when the widget covers other
   hostnames (for example `localhost` in local development).

   Set the public site key for the frontend build as `VITE_TURNSTILE_SITE_KEY`. The
   frontend renders the Turnstile widget only when this value is present.

4. Store the EmailOctopus API key and the update-link signing secret as Worker secrets:

   ```bash
   npx wrangler secret put EMAILOCTOPUS_API_KEY
   npx wrangler secret put UPDATE_TOKEN_SECRET
   ```

   Generate `UPDATE_TOKEN_SECRET` with something like `openssl rand -base64 48` and keep
   it stable: it signs the email-bound contact-id tokens used by the `/update` page.
   Changing it invalidates existing update links (they can be reissued by re-running the
   backfill script).

   The Worker will look up the list named `TireSwap reminders` automatically. If you
   want to pin a specific list ID, also run:

   ```bash
   npx wrangler secret put EMAILOCTOPUS_LIST_ID
   ```

   The API key is account-wide. Never commit it or put it in frontend code.

   Optionally configure where the daily signup cap alert is posted (see below):

   ```bash
   npx wrangler secret put SIGNUP_ALERT_WEBHOOK_URL
   ```

   The URL must be `https://`. Any JSON webhook works (for example an ntfy.sh topic
   URL or a chat service webhook); the Worker POSTs a small JSON body once per UTC day
   when the cap is first reached.

5. Add a text custom field named `UpdateToken` (merge tag `UpdateToken`) to the TireSwap
   reminders list in EmailOctopus before deploying. New signups store a signed update
   token in it, and the signup confirmed and reminder templates link to
   `https://tireswap.app/update#token={{UpdateToken}}`. For contacts created before this
   field existed, backfill tokens once:

   ```bash
   EMAILOCTOPUS_API_KEY=... UPDATE_TOKEN_SECRET=... npm run backfill:update-tokens
   ```

   See `scripts/backfill-update-tokens.mjs`; pass `-- --dry-run` to preview.

6. The cross-instance daily signup cap uses a SQLite-backed Durable Object bound as
   `SIGNUP_CAP` in `wrangler.toml`. There is nothing to create by hand: the
   `[[migrations]]` entry (`new_sqlite_classes = ["SignupCap"]`) provisions the class on
   the first deploy. SQLite-backed Durable Objects work on the Workers Free plan. The cap
   defaults to 1000 new contacts per UTC day and can be changed with `DAILY_SIGNUP_CAP`
   in `[vars]`.

7. Deploy the Worker:

   ```bash
   npm run deploy
   ```

   `wrangler.toml` attaches the Worker to `api.tireswap.app` with `workers_dev = false`,
   so the Worker is not reachable on a `*.workers.dev` address. The frontend defaults to
   `https://api.tireswap.app/subscribe`. If the custom domain is not attached yet, set
   `VITE_REMINDERS_ENDPOINT` in the frontend build to the deployed Worker URL.

8. Rebuild and deploy the frontend with `VITE_TURNSTILE_SITE_KEY` set so the signup form
   renders the Turnstile widget. The `/update` page uses the same base as
   `VITE_REMINDERS_ENDPOINT` (replace `/subscribe` with `/update/lookup` and `/update`).

`wrangler.toml` also defines the `RATE_LIMITER` binding (10 requests per 60 seconds per
client IP, per Cloudflare data centre). The Worker checks it after route and origin checks
and before reading the request body, so invalid or oversized requests are rate limited too.

`DAILY_SIGNUP_CAP` caps new contacts created through `/subscribe` across all Worker
instances for the current UTC day. A single SQLite-backed Durable Object
(`SignupCap`, binding `SIGNUP_CAP`, object name `daily-signup-cap`) serializes every
reservation, so concurrent requests cannot overshoot the cap. Each verified `/subscribe`
request reserves a slot before EmailOctopus is called, and the slot is released again when
the request does not create a new contact: a duplicate address (EmailOctopus `409`) or a
failed request leaves the count unchanged. Only successful new contacts count.

Once the count reaches the cap (default 1000), the Worker returns
`429 {"error": "daily_cap_reached"}` with a `Retry-After` header (seconds until the next
UTC midnight), and the frontend tells the visitor that today's limit is reached. On the
first refusal of the day the Worker logs
`signup_daily_cap_reached date=... count=... cap=...` and, when
`SIGNUP_ALERT_WEBHOOK_URL` is set, POSTs
`{"event": "signup_daily_cap_reached", "site": "tireswap.app", "date": ..., "count": ..., "cap": ...}`
to that URL. Further capped requests that day do not repeat the alert. Honeypot, invalid,
health, preflight, and `/update` requests are not counted. This is an abuse ceiling, not
a traffic target, and it does not stop a distributed attack (see the WAF section). If the
binding is missing or the Durable Object call fails (`signup_cap_unavailable` is logged),
signups proceed without the cap.

## WAF rate limit (account-side)

A Cloudflare WAF rate limiting rule on `api.tireswap.app` is not configured in this
repository and must be applied separately on the Cloudflare account. Recommended rule:

- Rate limit `POST https://api.tireswap.app/subscribe` and
  `POST https://api.tireswap.app/update*` (covers `/update` and `/update/lookup`) to a low
  global threshold such as 60 requests per minute combined across all IPs and data
  centres, with a block or managed challenge action.

The Worker's per-IP rate limit and the daily signup cap do not stop a distributed attack;
the edge rule is the first line of defence and should be tuned to normal signup volume.

## Local testing

```bash
npm test
```

For local integration testing, copy `.dev.vars.example` to `.dev.vars` (gitignored) and
adjust it. Localhost origins belong only in `.dev.vars`; production `wrangler.toml` keeps
only the `tireswap.app` origins. The example uses Cloudflare's always-pass Turnstile test
keys, which are for local development only.

Run `npx wrangler dev` and point the frontend at `http://localhost:8787/subscribe` with
`VITE_REMINDERS_ENDPOINT`, and set `VITE_TURNSTILE_SITE_KEY` to the matching Turnstile
test site key.

## API

`POST /subscribe` accepts:

```json
{
  "email": "driver@example.com",
  "city_id": "c-6167865",
  "springDate": "2027-04-25",
  "fallDate": "2027-10-29",
  "consent": true,
  "newsOffers": false,
  "source": "results",
  "website": "",
  "turnstileToken": "token-from-turnstile-widget"
}
```

`city_id` must be a location id from `backend/data/locations.csv` (the same ids as
`locations.json`). The Worker resolves the city name and province from its embedded
allowlist (`worker/src/locations.js`, generated by
`scripts/build_worker_locations.py`) and ignores any client-supplied `city`/`province`
text. Reminder dates must be real `YYYY-MM-DD` dates between today and roughly 13
months ahead (UTC).

Request bodies are limited to 4096 bytes. A declared `Content-Length` over the limit is
rejected before reading the body; otherwise the Worker reads `request.body` with a stream
reader and cancels it as soon as the accumulated byte count exceeds the limit. Both return
`413 {"error": "request_too_large"}`. Requests without a readable body stream fall back to
`request.text()` with a byte-length check. Request order is route, origin, per-IP rate
limit, body size, JSON parsing, field validation, Turnstile verification, daily signup cap
(`/subscribe` only), then EmailOctopus.

Responses:

- `{"ok": true, "state": "confirmation_sent"}` for a new contact and for an existing
  contact. The public form never updates an existing contact and never revives an
  unsubscribed or pending contact. A `409` from EmailOctopus returns the same response as
  a fresh signup so the endpoint cannot be used to check list membership or overwrite
  someone else's reminder fields.
- Error responses use `{"error": "..."}`: `invalid_email`, `invalid_city`,
  `invalid_date`, `no_dates`, `consent_required`, `turnstile_failed`,
  `rate_limited` (429 with `Retry-After`), `daily_cap_reached` (429 with `Retry-After`),
  `request_too_large` (413), `forbidden_origin` (403), `not_configured` (500), and
  `email_service_unavailable` (502).

Existing subscribers who want to change their reminder city or dates use the signed
update link included in the signup confirmed email and every reminder (`https://tireswap.app/update#token=...`, backed
by the `UpdateToken` contact field). The link puts the token in the URL fragment so it is
not sent to servers or analytics, and the `/update` page reads it from `location.hash`,
then removes the fragment with `history.replaceState`. Tokens are
`v2.<contactId>.<base64url(HMAC-SHA256(contactId))>`, where `contactId` is the
EmailOctopus contact id (lowercase hex MD5 of the normalized email address). The token
does not contain the email address; the Worker looks the contact up by id and reads
`email_address` from the response, confirming it matches the id before returning it or
updating the contact. The HMAC is keyed by `UPDATE_TOKEN_SECRET`, so the link is
unforgeable without the secret and never exposes a way to edit another address. Legacy
`v1` tokens that embedded the email are rejected as `invalid_token`. The `/update` page
loads the current fields and saves only `City`, `Province`, `SpringDate`, and `FallDate`;
it never changes the contact status, so it cannot resubscribe an unsubscribed address or
trigger a re-confirmation loop. Public `/subscribe` remains non-mutating for existing
contacts.

`POST /update/lookup` accepts `{"token": "..."}` and returns the subscriber's current
`email`, `city`, `province`, `cityId` (matched against the allowlist, or null),
`springDate`, and `fallDate`. `POST /update` accepts
`{"token", "city_id", "springDate", "fallDate"}` (same `city_id` allowlist and 13-month
date window as signup) and returns `{"ok": true, "state": "updated"}`. Update errors:
`invalid_token` (400), `invalid_city`/`invalid_date`/`no_dates` (400), `not_subscribed`
(409 for pending or
unsubscribed contacts), `subscriber_not_found` (404), `rate_limited` (429), and
`not_configured` (500 if `UPDATE_TOKEN_SECRET` or `EMAILOCTOPUS_API_KEY` is missing).

Run `npm run backfill:update-tokens -- --dry-run` and then without `--dry-run` once after
creating the `UpdateToken` field to populate tokens for existing confirmed contacts.

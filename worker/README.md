# TireSwap reminders Worker

Cloudflare Worker that accepts email reminder signups from `tireswap.app` and creates pending contacts in EmailOctopus. EmailOctopus sends the double opt-in confirmation; only confirmed contacts receive the reminder automations. Requests are protected by Cloudflare Turnstile and a Workers rate limiting binding.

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

4. Store the EmailOctopus API key as a Worker secret:

   ```bash
   npx wrangler secret put EMAILOCTOPUS_API_KEY
   ```

   The Worker will look up the list named `TireSwap reminders` automatically. If you
   want to pin a specific list ID, also run:

   ```bash
   npx wrangler secret put EMAILOCTOPUS_LIST_ID
   ```

   The API key is account-wide. Never commit it or put it in frontend code.

5. Deploy the Worker:

   ```bash
   npm run deploy
   ```

   `wrangler.toml` attaches the Worker to `api.tireswap.app` with `workers_dev = false`,
   so the Worker is not reachable on a `*.workers.dev` address. The frontend defaults to
   `https://api.tireswap.app/subscribe`. If the custom domain is not attached yet, set
   `VITE_REMINDERS_ENDPOINT` in the frontend build to the deployed Worker URL.

6. Rebuild and deploy the frontend with `VITE_TURNSTILE_SITE_KEY` set so the signup form
   renders the Turnstile widget.

`wrangler.toml` also defines the `RATE_LIMITER` binding (10 requests per 60 seconds per
client IP, per Cloudflare data centre). A WAF rate limiting rule on `api.tireswap.app` is optional as
an additional layer.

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
  "city": "Toronto",
  "province": "ON",
  "springDate": "2027-04-25",
  "fallDate": "2027-10-29",
  "consent": true,
  "newsOffers": false,
  "source": "results",
  "website": "",
  "turnstileToken": "token-from-turnstile-widget"
}
```

Responses:

- `{"ok": true, "state": "confirmation_sent"}` for a new contact and for an existing
  contact. The public form never updates an existing contact and never revives an
  unsubscribed or pending contact. A `409` from EmailOctopus returns the same response as
  a fresh signup so the endpoint cannot be used to check list membership or overwrite
  someone else's reminder fields.
- Error responses use `{"error": "..."}`: `invalid_email`, `invalid_city`,
  `invalid_date`, `no_dates`, `consent_required`, `turnstile_failed`,
  `rate_limited` (429 with `Retry-After`), `request_too_large` (413),
  `forbidden_origin` (403), `not_configured` (500), and `email_service_unavailable` (502).

Existing subscribers who want to change their reminder dates cannot do so through the
public form. A signed update link or an EmailOctopus preferences link is a follow-up; the
privacy policy wording for unsubscribe finality should be updated when this Worker change
is deployed.

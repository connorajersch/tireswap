# TireSwap reminders Worker

Cloudflare Worker that accepts email reminder signups from `tireswap.app` and creates pending contacts in EmailOctopus. EmailOctopus sends the double opt-in confirmation; only confirmed contacts receive the reminder automations.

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

3. Store the EmailOctopus API key as a Worker secret:

   ```bash
   npx wrangler secret put EMAILOCTOPUS_API_KEY
   ```

   The Worker will look up the list named `TireSwap reminders` automatically. If you
   want to pin a specific list ID, also run:

   ```bash
   npx wrangler secret put EMAILOCTOPUS_LIST_ID
   ```

   The API key is account-wide. Never commit it or put it in frontend code.

4. Deploy:

   ```bash
   npm run deploy
   ```

   `wrangler.toml` attaches the Worker to `api.tireswap.app`. The frontend defaults to
   `https://api.tireswap.app/subscribe`. If the custom domain is not attached yet, set
   `VITE_REMINDERS_ENDPOINT` in the frontend build to the deployed Worker URL.

## Local testing

```bash
npm test
```

For local integration testing, run `npx wrangler dev` and point the frontend at
`http://localhost:8787/subscribe` with `VITE_REMINDERS_ENDPOINT`.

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
  "website": ""
}
```

Responses:

- `{"ok": true, "state": "confirmation_sent"}` for a new, pending, or resubscribed contact.
- `{"ok": true, "state": "updated"}` for an already subscribed contact whose dates were updated.
- `{"ok": true, "state": "pending"}` for an existing unconfirmed contact.

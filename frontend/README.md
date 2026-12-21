# TireSwap Frontend

React + Vite app for the TireSwap UI.

## Getting Started

```bash
npm install
npm run dev
```

Then open the URL printed by Vite.

## Environment Variables

Create a `.env.local` file in `frontend/` with:

```bash
VITE_API_BASE_URL=http://localhost:8080
VITE_API_TOKEN=replace-me
```

`.env.example` provides a starter template.

`VITE_API_TOKEN` is a public client token created against the backend database (`cd backend && cargo run -- --create-token web`). Vite inlines it into the bundle at build time, so set it in the environment for production builds too (`VITE_API_TOKEN=... npm run build`); without it the app sends no `Authorization` header and `/api/*` requests return 401.

### Static data mode (GitHub Pages)

- `VITE_DATA_MODE` - `api` calls the Rust backend; `static` reads the precomputed JSON bundle from `public/data/` (see the root README). Defaults to `api` when `VITE_API_BASE_URL` is set, otherwise `static`.
- `VITE_BASE_PATH` - URL base for the build, e.g. `/tireswap/` for a GitHub Pages project site. Defaults to `/`.

In static mode no token or backend is needed: search runs against `data/locations.json` in the browser and results are fetched from `data/r/<id>.json`. Generate the bundle with `make static-data` from the repository root. `npm run build` also copies `index.html` to `404.html` so deep links such as `/results` work on GitHub Pages.

## Analytics and privacy

Analytics is Umami Cloud, loaded only in production builds for `tireswap.app`:

- `VITE_UMAMI_WEBSITE_ID` - optional override for the public Umami website ID. `src/lib/analytics.ts` defaults to the `tireswap.app` property ID.
- `VITE_ANALYTICS_DOMAIN` - domain allowlist, defaults to `tireswap.app`.

The tracker uses `data-exclude-search="true"` so query strings never reach analytics. Results URLs contain postal codes and coordinates; those are kept out of analytics.

Events:

| Event             | Properties                      | When                                     |
| ----------------- | ------------------------------- | ---------------------------------------- |
| `results_view`    | `city_id`, `province`, `kind`   | A city result loads successfully         |
| `reminder_open`   | `city_id`, `province`           | The Remind me panel opens                |
| `calendar_export` | `city_id`, `province`, `method` | Google Calendar click or `.ics` download |
| `why_dates_open`  | `city_id`, `province`           | The methodology section opens            |

Never send postal codes, coordinates, raw search queries, `location` labels, emails, IP addresses, or user identifiers. Sponsor reports use aggregate counts only.

The public policy lives at `/privacy` and is linked from the sitewide footer, with an additional link in the Explore panel. Update it before adding email reminders, accounts, sponsor click tracking, or any new analytics event.

## How the UI fits together

| Route                            | What it shows                                        |
| -------------------------------- | ---------------------------------------------------- |
| `/`                              | Search, on top of the tire                           |
| `/results?...`                   | The two swap dates for a place. Old links still work |
| `/explore?region=on&data_id=...` | Explore Canada map (static mode only)                |
| `/privacy`                       | Privacy policy and analytics disclosure              |

- The tire is one canvas owned by `src/lib/wheel.ts` (`WheelEngine`). `AppLayout` creates it once and it stays mounted on every route, so it keeps its position and momentum. Pages talk to it through `useShell()` and `useWheelState()` in `src/lib/wheelContext.ts`.
- One full turn is 365 days. Swap days are days of a non-leap year, the same as in the Rust analyzer.
- `src/lib/canadaMap.ts` draws the map. `ExplorePanel` stays mounted so it can slide shut, and loads `map.json` the first time it opens.
- Canvas colors in `src/lib/theme.ts` repeat the custom properties in `src/index.css`. Change both. `PHONE_WIDTH` in the same file matches the 900 px breakpoint.
- The legal dates in `src/lib/rules.ts` (Quebec and B.C.) are written by hand. They were checked in December 2026.
- The font is Anybody (OFL), self-hosted through `@fontsource-variable/anybody`.

## Scripts

- `npm run dev` - start the dev server
- `npm run typecheck` - run TypeScript checks
- `npm run build` - production build
- `npm run preview` - preview the production build
- `npm run lint` - run ESLint
- `npm run format` - run Prettier

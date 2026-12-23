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

### Static data mode (the live site)

- `VITE_DATA_MODE` - `api` calls the Rust backend; `static` reads the precomputed JSON bundle from `public/data/` (see the root README). Defaults to `api` when `VITE_API_BASE_URL` is set, otherwise `static`.
- `VITE_BASE_PATH` - URL base for the build, for hosting under a subpath. Defaults to `/`.

In static mode no token or backend is needed: search runs against `data/locations.json` in the browser and results are fetched from `data/r/<id>.json`. Generate the bundle with `make static-data` from the repository root. `npm run build` also copies the empty `index.html` to `404.html`, for addresses that do not exist, and to `app.html`, for app routes without a file of their own, such as `/results`. Those routes are listed in `public/_redirects`; add new routes there too.

## Analytics and privacy

Analytics is Umami Cloud, loaded only in production builds for `tireswap.app`:

- `VITE_UMAMI_WEBSITE_ID` - optional override for the public Umami website ID. `src/lib/analytics.ts` defaults to the `tireswap.app` property ID.
- `VITE_ANALYTICS_DOMAIN` - domain allowlist, defaults to `tireswap.app`.

The tracker uses `data-exclude-search="true"` so query strings never reach analytics. Results URLs contain coordinates, and older ones a postal code; those are kept out of analytics. City page addresses do show up as pageviews and name the city.

Events:

| Event             | Properties                      | When                                       |
| ----------------- | ------------------------------- | ------------------------------------------ |
| `results_view`    | `city_id`, `province`, `kind`   | A city result loads successfully           |
| `reminder_open`   | `city_id`, `province`           | The Remind me panel opens                  |
| `calendar_export` | `city_id`, `province`, `method` | Google Calendar click or `.ics` download   |
| `why_dates_open`  | `city_id`, `province`           | The methodology section opens              |
| `sponsor_view`    | `spot`                          | The sponsor spot was on screen (see below) |
| `sponsor_click`   | `spot`                          | The sponsor spot is clicked                |

Never send postal codes, coordinates, raw search queries, the `location` URL parameter, emails, IP addresses, or user identifiers. Sponsor reports use aggregate counts only.

The public policy lives at `/privacy` and is linked from the sitewide footer, with an additional link in the Explore panel. Update it before adding accounts or any new analytics event.

## City sponsors

Every city's results have a sponsor spot above the buttons (`src/components/SponsorSpot.tsx`). It shows the city's sponsor, or an invitation that links to `/business/`. Views and clicks are counted either way.

To add a sponsor, add an entry to `SPONSORS` in `src/lib/sponsors.ts` and merge it. It appears on its `from` date and goes back to the invitation after its `until` date, with no second deploy. The tests check the city name, link, dates and overlaps.

To see views per city, open the site in Umami, choose the dates, then **Events**, **Properties**, `sponsor_view`, `spot`. Each row is a city and its count:

- `Windsor, ON (open)`: views while the city had no sponsor
- `Windsor, ON (Joe's Tire)`: views while Joe's Tire sponsored it

`sponsor_click` works the same way.

- A view counts once per page open, after at least half of the spot has been on screen for one second. If the window is too short to show it, it counts only once the visitor scrolls to it.
- City and sponsor share one property because Umami bills every property as another event, and the free plan includes 100,000 a month.
- The free plan keeps six months of data, so export each season's numbers when it ends.

## City pages

`/results` has one address per search, so `public/_headers` marks it `noindex` and search engines skip it. Cities with at least 25,000 people (197 of them) get a real page instead, such as `/on/windsor/`, plus one page per province that lists them.

- `src/lib/cityPages.ts` decides which cities qualify (`CITY_PAGE_MIN_POPULATION`) and what their addresses are. The app and the build both use it.
- After `vite build`, `scripts/postbuild.mjs` runs `src/prerender.tsx` to write the homepage, business, city and province HTML files and `sitemap.xml`. It skips this step when `public/data/` is missing.
- Each city page carries its own data as JSON, so the app starts without fetching anything. The app replaces the prerendered markup of city and province pages once it loads.
- The homepage is prerendered from the full app and hydrated, so its first render must not depend on `window`, the date or anything else only the browser knows.

## How the UI fits together

| Route                            | What it shows                                         |
| -------------------------------- | ----------------------------------------------------- |
| `/`                              | Search, on top of the tire                            |
| `/results?...`                   | The two swap dates for a place. Old links still work  |
| `/on/windsor/`                   | The same page for a larger city, with its own address |
| `/on/`                           | Every city page in a province, with dates             |
| `/explore?region=on&data_id=...` | Explore Canada map (static mode only)                 |
| `/business/`                     | For businesses: how to sponsor a city                 |
| `/privacy`                       | Privacy policy and analytics disclosure               |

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

# TireSwap

TireSwap recommends when to swap between summer and winter tires for any Canadian city or postal code. It uses daily temperature records from Environment and Climate Change Canada (ECCC) climate stations. The site runs as static files on Cloudflare, so there is no server, account, or API key at runtime.

Live site: https://tireswap.app/

## How the dates are picked

Winter tires are meant for temperatures below 7°C. For each station and year, TireSwap computes two dates from the daily mean temperature:

- Spring: the day after the last spring day (day 180 or earlier) where the trailing 7-day mean is below 7°C. Days with fewer than 5 observed temperatures in the window are ignored.
- Fall: the first fall day (day 182 or later) where the trailing 7-day mean is below 7°C.

A 7-day mean is used so that one cold day does not move a year's date. After that, per-station results are cleaned up and averaged:

- Yearly dates more than 21 days from the station's median are dropped when at least 4 years exist and at least 3 remain.
- The station's typical date is the mean of the remaining years.
- The five closest stations are used. Stations more than 300 m above the town are skipped, because a ski hill stays cold for weeks longer than the city below it.
- Nearby stations are combined with a weight of 1 / (distance in km + 25). The closest station matters most, but a single very close station does not take over.
- The weighted day-of-year is rounded to the nearest day.

The results page shows the stations used, the distance range, how many stations and years had data for each season, and any years excluded as outliers.

## What the site does

- Search by city name or postal code. A postal code brings up its town, or the closest listed towns if it is a small place. The first three characters are enough in cities; rural areas cover many towns, so the full code is more exact.
- View the summer and winter dates on a tire that turns once per year. The tire keeps its position between pages.
- Read "Why these dates" for the stations, years, and data behind a recommendation. For Quebec and B.C. the page also shows the provincial winter tire rule with a link to the government page.
- Add either date to Google Calendar or download an .ics file.
- Open Explore Canada to see the whole country colored by swap date for a chosen day, play through the year, and see which places are swapping that week. This page is only available in the static build.

## Data sources

- Weather observations: ECCC daily climate data, fetched with one request per station-year. The analysis window is the current year plus the five prior years, using about 950 active Canadian stations with at least five years of records.
- Locations: [GeoNames](https://www.geonames.org/) (CC BY 4.0). `backend/data/locations.csv` has 1,636 cities and 1,651 postal code FSAs, with the elevation of each (a postal area uses its nearest populated place). `scripts/build_locations.py` regenerates it from the GeoNames downloads. `backend/data/postal_towns.csv` maps postal codes to those cities (`scripts/build_postal_towns.py`).
- Map tiles: [Natural Earth](https://www.naturalearthdata.com/) (public domain). `backend/data/map_tiles.csv` has 1,506 tiles. `scripts/build_map_tiles.mjs` regenerates it.

## Project layout

```
tireswap/
├── backend/     # Rust: data collection, analyzer, API server, static bundle generator
├── frontend/    # React 18 + Vite + TypeScript UI
├── scripts/     # Build, local debug, and data generation scripts
├── Makefile
└── .github/workflows/
```

Component docs: [backend/README.md](backend/README.md), [backend/API.md](backend/API.md), [frontend/README.md](frontend/README.md).

## How the site is built

`.github/workflows/deploy-site.yml` builds and deploys the live site. It runs on pushes to `main`, on the first of each month (to roll the six-year window forward), and on manual dispatch. The build:

1. Compiles the Rust backend, which is used at build time only.
2. Refreshes the SQLite climate database with `--update-db`. The database is cached between runs, so only new data is downloaded. Failed requests are tried again. If the station list or more than 1% of the temperature downloads still fail, the build stops and the live site stays as it is.
3. Runs `--precompute frontend/public/data`, which analyzes all 3,287 locations and writes `locations.json`, `postal.json`, `map.json`, and `r/<id>.json` (one file per location).
4. Builds the frontend with `VITE_DATA_MODE=static`. This also writes a page for each city of 25,000 people or more, a page per province, and `sitemap.xml`.
5. Uploads `frontend/dist` to the `tireswap-site` Worker, which serves static files only. Its settings are in `frontend/wrangler.toml`.

One-time setup: add two repository Actions secrets, `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`. Create the token under Account API tokens in Cloudflare with these permissions:

- Account policy: Workers, Admin (the first deploy creates the Worker, which Editor cannot do)
- Zone policy, limited to `tireswap.app`: Workers Routes, Edit, and Zone, Read

The Worker runs on the route `tireswap.app/*`, in front of the DNS records. Two redirects are Cloudflare zone settings rather than files in this repository: `www.tireswap.app` to `tireswap.app` (a redirect rule) and HTTP to HTTPS (Always Use HTTPS).

### Local static build

```bash
make static-data      # precompute frontend/public/data from backend/tireswap.db
make static-build     # precompute and build the site as deployed
```

An incremental `--update-db` does not recompute switch dates for years it already has, so after a methodology change run a full refresh before comparing a local build to the live site:

```bash
cargo run --release --manifest-path backend/Cargo.toml -- --db-path backend/tireswap.db --update-db --full-refresh
```

## API mode (local development)

The backend can also run as an HTTP server instead of a static build. The live site does not use this path, but the frontend supports it for local work. By default the server binds `127.0.0.1`; pass `--host` explicitly to expose it on the LAN.

- `GET /health` is public.
- `GET /api/optimal-dates?latitude=...&longitude=...[&num_stations=5]` returns the recommendation.
- `GET /api/search?query=...` resolves a city or postal code against the same GeoNames index (`backend/data/locations.csv`) that the static build uses. No external geocoding service or API key is involved.
- All `/api/*` routes require a bearer token created with `--create-token`. Tokens are stored as SHA-256 hashes and have a per-minute rate limit. The frontend sends the token from `VITE_API_TOKEN`.

See [backend/README.md](backend/README.md) and [backend/API.md](backend/API.md) for details. To run the backend and frontend dev servers together:

```bash
make debug
```

## Development

```bash
# backend
cargo test --manifest-path backend/Cargo.toml --locked

# frontend
cd frontend && npm ci && npm run build
```

`.github/workflows/ci.yml` runs the backend tests and the frontend typecheck and build on pushes to `main`.

Known gaps: the API rate limit is tracked per token rather than per client IP and `/api/optimal-dates` is recomputed on every request with no response cache.

## License

TireSwap is licensed under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0). You can use, modify, and distribute it under those terms. If you modify it or run it as a network service, the license requires you to release your version under the same license.

For commercial use without those obligations, a separate commercial license is available from the copyright holder.

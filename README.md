# TireSwap 🚗❄️

A smart web service that helps Canadian drivers determine the optimal dates to switch between summer and winter tires based on decades of historical weather data.

## Why TireSwap?

Every year, Canadian drivers face the same question: when should I switch my tires? Switch too early and you waste money on unnecessary wear. Switch too late and you risk your safety on icy roads—and potential fines in provinces with mandatory winter tire regulations.

TireSwap solves this problem by analyzing years of historical weather patterns from your specific location to provide data-driven recommendations. No more guessing, no more relying on arbitrary calendar dates. Just smart, localized advice based on real climate trends.

## What We Use

Winter tires are engineered to perform better below 7°C, while summer tires excel above that threshold. TireSwap analyzes:

- **Temperature Patterns**: When does your area consistently cross the 7°C threshold?
- **Multi-Year Trends**: Statistical analysis across recent years of data for reliable predictions
- **Local Climate Stations**: Uses the nearest weather stations for local results

## How It Works

1. **Find Your Location**: Enter your city or postal code
2. **Get Personalized Dates**: Receive optimal switch dates based on historical data from nearby climate stations
3. **Plan Ahead**: Schedule your tire appointments with confidence, knowing you're making a data-informed decision

## Project Components

TireSwap consists of two main components:

- **Backend**: Data aggregation, analysis engine, and REST API (see [backend/README.md](backend/README.md))
- **Frontend**: React + Vite user interface scaffold (see [frontend/README.md](frontend/README.md))

## Data Sources

TireSwap uses official data from:
- [Government of Canada Climate Data API](https://api.weather.gc.ca/)
- Historical weather observations from Environment and Climate Change Canada

Location search data (Canadian city names, province codes and postal-code FSA centroids) comes from [GeoNames](https://www.geonames.org/) (CC BY 4.0): the Canadian postal code extract (`zip/CA.zip`) and the Canadian gazetteer extract (`dump/CA.zip`). `scripts/build_locations.py` regenerates `backend/data/locations.csv` from those downloads.

All weather data is freely available and publicly accessible, ensuring transparency and reproducibility.

## Getting Started

This project is organized as a monorepo:

```
tireswap/
├── backend/     # Data processing and API server
├── frontend/    # Web application
└── README.md    # This file
```

For setup and development instructions, see the README in each component directory.

### Frontend Quickstart

```bash
cd frontend
npm install
npm run dev
```

Create a `frontend/.env.local` file with:

```bash
VITE_API_BASE_URL=http://localhost:8080
VITE_API_TOKEN=replace-me
```

`VITE_API_TOKEN` is a public client token created against the backend database:

```bash
cd backend
cargo run -- --create-token web   # prints the token once; paste it into VITE_API_TOKEN
```

## Build, Deploy, and Local Debug Tooling

The repository includes script-first tooling for local debug and VPS deployment:

```bash
# build backend + frontend production artifacts
make build

# package a release tarball into dist/
make package RELEASE=20260305153000

# deploy on a VPS (run on the VPS host)
make deploy RELEASE=20260305153000

# rollback on a VPS (run on the VPS host)
make rollback RELEASE=20260304120000

# run backend + frontend together for local debugging
make debug
```

Script entrypoints:

- `scripts/build_backend.sh`
- `scripts/build_frontend.sh`
- `scripts/package_release.sh <release_id>`
- `scripts/deploy_vps.sh <release_id>`
- `scripts/rollback_vps.sh <release_id>`
- `scripts/debug_local.sh [--update-db-first]`

Deployment templates are in `deploy/systemd/` and `deploy/nginx/`.

### GitHub Actions CI/CD

`.github/workflows/ci-deploy.yml` runs tests/build/package on `main` and can deploy to a VPS over SSH.

Set these repository secrets to enable deployment:

- `VPS_HOST`
- `VPS_USER`
- `VPS_SSH_KEY`
- `VPS_SSH_PORT` (optional, defaults to `22`)
- `VITE_API_TOKEN` (public client token inlined into the frontend bundle at build time; deploy is skipped without it)

### Static hosting on GitHub Pages (no backend)

The whole site can run as static files on GitHub Pages: the Rust analyzer runs at **build time** and the frontend reads precomputed JSON. No API server, no token, no geocoding quota and no per-request cost.

How it works:

1. `backend/data/locations.csv` lists every Canadian FSA (3-character postal code area) plus populated places with population >= 1,000 (or an administrative seat), with coordinates from GeoNames.
2. `backend --precompute <dir>` runs the same analyzer used by `/api/optimal-dates` once per location and writes `locations.json` (search index, with each place's swap days) plus `r/<id>.json` (one recommendation per location). It also analyzes the 1,506 tiles in `backend/data/map_tiles.csv` and writes `map.json` for the Explore Canada page. 3,287 locations take about 0.5 seconds and the bundle is ~3 MB (~450 bytes gzipped per result).
3. The frontend picks its data source from `VITE_DATA_MODE` (`static` or `api`). It defaults to `static` when `VITE_API_BASE_URL` is unset, and `static` search resolves cities and postal codes entirely in the browser.

Local preview:

```bash
make static-data      # precompute frontend/public/data from backend/tireswap.db
make static-build     # VITE_BASE_PATH=/tireswap npm run build (plus 404.html fallback)
```

`.github/workflows/deploy-pages.yml` builds the Rust tool, refreshes the climate DB (`--update-db`, cached between runs), precomputes the data bundle, builds the frontend with the Pages base path, and deploys `frontend/dist`. It runs on pushes to `main`, monthly on a schedule (so the six-year data window rolls forward), and on manual dispatch.

One-time setup: in the repository Settings -> Pages, set **Source** to **GitHub Actions**.

### Client tokens in production

`/api/*` requires a bearer token; `/health` stays public. Create the production token against the service database (the database lives at `/var/lib/tireswap/tireswap.db` per the systemd unit):

```bash
sudo -u tireswap /opt/tireswap/current/backend/bin/tireswap-backend \
  --db-path /var/lib/tireswap/tireswap.db --create-token web
```

Copy the printed token into the `VITE_API_TOKEN` GitHub Actions secret (or export it before running `./scripts/build_frontend.sh` for a manual build), then redeploy. Vite inlines the value at build time: to rotate a token, create the new token, update the secret, redeploy, then revoke the old token by name:

```bash
sudo -u tireswap /opt/tireswap/current/backend/bin/tireswap-backend \
  --db-path /var/lib/tireswap/tireswap.db --revoke-token web
```

## Development Roadmap

- ✅ Climate station data collection infrastructure
- ✅ Historical weather data analysis engine
- ✅ Recommendation algorithm (temperature-based)
- ✅ REST API server with location-based queries
- ✅ Nearest station selection algorithm
- ✅ Web frontend scaffold
- 📋 Postal code and city name search
- 📋 Multi-year trend visualization
- 📋 Mobile-responsive design
- 📋 Confidence intervals and data quality indicators

## License

This project is open source and available under the MIT License.

## Acknowledgments

- Weather data provided by [Environment and Climate Change Canada](https://weather.gc.ca/)

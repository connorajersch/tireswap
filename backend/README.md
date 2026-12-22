# Tire Swap Weather Station Finder

A Rust-based backend tool and REST API that helps determine optimal tire swap dates based on weather station data and climate metrics across Canada. The tool fetches real-time weather station data, stores it locally, and analyzes climate patterns to provide personalized recommendations for when to switch between summer and winter tires based on your location.

## Features

- **REST API Server**: Run as a web service to provide tire swap recommendations via HTTP endpoints
- **Weather Station Data Collection**: Fetches active weather stations from Environment Canada's API
- **Climate Data Analysis**: Retrieves historical climate data including:
  - First snowfall dates
  - Last snowfall dates
  - Recommended summer tire switch dates
  - Recommended winter tire switch dates
- **Tire Swap Analyzer**: Analyzes the k-nearest weather stations to your location and calculates average optimal tire change dates
- **Nearest Station Finder**: Uses KD-tree spatial indexing to quickly find the closest weather stations to any location
- **Local Database**: Stores all data in a SQLite database for offline access and faster queries
- **Smart Filtering**: Only includes stations that are currently active (reported data within the last week) and have at least 5 years of historical data
- **Thread-Safe**: Uses Mutex-protected database connections for safe concurrent access

## Prerequisites

- **Rust**: Install from [rust-lang.org](https://rust-lang.org/tools/install/)
- **Cargo**: Comes with Rust installation

## Installation

1. Navigate to the backend directory:
   ```bash
   cd /path/to/tireswap/backend
   ```

2. Build the project:
   ```bash
   cargo build --release
   ```

## Usage

### Running as a REST API Server

Start the API server to provide tire swap recommendations via HTTP:

```bash
# Start the server on default port (3000)
cargo run -- --serve

# Start on a custom port
cargo run -- --serve --port 8080

# Allow access from the local network (not recommended for development)
cargo run -- --serve --host 0.0.0.0

# Use a custom database file
cargo run -- --serve --db-path /path/to/custom.db

# Search a different locations file
cargo run -- --serve --locations path/to/locations.csv
```

By default the server binds `127.0.0.1` (local machine only). Use `--host` to override the bind address if LAN access is needed.

Once running, the API will be available at `http://localhost:3000` (or your custom port).

### Client tokens and rate limiting

`GET /health` is public. Every `/api/*` request needs a public client token in the `Authorization: Bearer <token>` header. Tokens are stored as SHA-256 hashes in the SQLite `client_tokens` table, so the plaintext is shown only once when you create it.

```bash
# Create a token (default limit: 60 requests per minute) and copy the printed value
cargo run -- --create-token web

# Create a token with a custom per-minute limit
cargo run -- --create-token staging --token-rate-limit 10

# List tokens (metadata only, never token values)
cargo run -- --list-tokens

# Revoke a token by name; takes effect on the next request
cargo run -- --revoke-token web
```

Requests with a missing, malformed, unknown, or revoked token get `401 Unauthorized`; requests over the token's per-minute budget get `429 Too Many Requests` with a `Retry-After` header. Authenticated responses (including throttled `429`s) include `X-RateLimit-Limit` and `X-RateLimit-Remaining`. The frontend reads its token from `VITE_API_TOKEN` and inlines it at build time.

`GET /api/search` matches city names and Canadian postal codes against the GeoNames index in `backend/data/locations.csv` (the same file `--precompute` uses). The CSV is loaded at startup; point `--locations` at a different file to search a different set. Postal codes map to towns through `backend/data/postal_towns.csv` (`--postal-towns`). No external geocoding service or API key is needed.

**API Endpoints:**

- `GET /health` - Health check endpoint
- `GET /api/optimal-dates?latitude={lat}&longitude={lon}&num_stations={n}` - Get tire swap recommendations

**Example API Requests:**

```bash
# Health check (no token needed)
curl http://localhost:3000/health

# Get recommendations for Toronto
curl -H "Authorization: Bearer $TIRESWAP_TOKEN" \
  "http://localhost:3000/api/optimal-dates?latitude=43.7&longitude=-79.4"

# Get recommendations for Vancouver using 10 stations
curl -H "Authorization: Bearer $TIRESWAP_TOKEN" \
  "http://localhost:3000/api/optimal-dates?latitude=49.28&longitude=-123.12&num_stations=10"
```

**Test Script:**

A test script is provided to quickly test all API endpoints:

```bash
./test_api.sh
```

For complete API documentation, see [API.md](API.md).

### First Time Setup: Populate the Database

Before using the tool (CLI or API), you need to populate the local database with weather station and climate data:

```bash
cargo run -- --update-db
```

This command will:
1. Fetch all active weather stations from Environment Canada
2. Store station information (location, name, coordinates) in the database
3. Download daily climate observations for each station's six-year analysis window (current year plus the five prior years), one request per station-year
4. Compute each year's tire swap dates and refresh the per-station recommendation
5. Display progress bars showing the collection status

**Note**: The initial population downloads roughly 6,000 station-year files and may take a few minutes. It only needs to happen once.

### Keeping the Database Up to Date

Run the same command again to refresh the data:

```bash
cargo run -- --update-db
```

Subsequent updates only grab what is new:
- Stations whose `DLY_LAST_DATE` has not moved since the last run are skipped without any download.
- Only the current year is re-downloaded for stations that reported new observations. The ECCC endpoint returns a whole year per request, so a year is the smallest unit it can serve.
- Downloaded years are stored in `yearly_data` and `year_fetches` records which station-years have been fetched, so older years are never requested again.
- After January 1st, the previous year is downloaded once more for updated stations to pick up late-arriving observations, then treated as final.
- The recommendation aggregates in `data` are recomputed from the stored per-year results.

To ignore the fetch records and re-download every year in the analysis window (for example after a data source issue):

```bash
cargo run -- --update-db --full-refresh
```

### CLI Mode: Get Tire Swap Recommendations

After populating the database, you can run the tool in CLI mode with your location coordinates to get tire swap recommendations:

```bash
# Analyze Windsor, ON
cargo run -- --latitude 42.3149 --longitude=-83.0364

# Analyze Calgary, AB
cargo run -- --latitude 51.0447 --longitude=-114.0719

# Analyze with more stations (10 instead of default 5)
cargo run -- --latitude 49.8951 --longitude=-97.1384 -n 10
```

This will:
1. Find the nearest weather stations to the specified coordinates (the elevation limit below does not apply here, because the command line has no elevation for the point)
2. Analyze climate data from all stations (default: 5 stations)
3. Calculate and display the average optimal tire change dates

### Example Locations

Some example Canadian cities you can try:

```bash
# Windsor, ON
cargo run -- --latitude 42.3149 --longitude=-83.0364

# London, ON
cargo run -- --latitude 42.9849 --longitude=-81.2453

# Thunder Bay, ON
cargo run -- --latitude 48.3809 --longitude=-89.2477

# Winnipeg, MB
cargo run -- --latitude 49.8951 --longitude=-97.1384

# Calgary, AB
cargo run -- --latitude 51.0447 --longitude=-114.0719
```

**Note**: For negative longitudes (west of prime meridian), use `--longitude=-VALUE` format with the equals sign.

### Generating the Static Site Bundle

The live site has no runtime backend. Instead, `--precompute` runs the analyzer once for every location in a CSV and writes static JSON files that the frontend fetches directly:

```bash
cargo run --release -- \
  --db-path backend/tireswap.db \
  --locations backend/data/locations.csv \
  --precompute frontend/public/data
```

Output:

- `locations.json`: search index with `id`, `city`, `province`, `postal_code` (FSA or null), coordinates, population, and `summer_day` / `winter_day` (day of a non-leap year, 1 to 365, or null).
- `postal.json`: location ids for each postal code, keyed by the first three characters or, in rural areas, the full code.
- `map.json`: the Explore Canada tiles as `[x, y, summer_day, winter_day]`, in the map space described in `frontend/src/lib/projection.ts`.
- `r/<id>.json`: one `OptimalDatesResponse`, byte-for-byte the same shape as `GET /api/optimal-dates`.

Location ids are restricted to lowercase letters, digits and `-` because they become file names; invalid or duplicate ids fail the run. `backend/data/locations.csv` is generated by `scripts/build_locations.py` from GeoNames data (CC BY 4.0). `backend/data/postal_towns.csv` comes from `scripts/build_postal_towns.py`, also GeoNames; rerun it after changing `locations.csv`. `backend/data/map_tiles.csv` is generated by `scripts/build_map_tiles.mjs` from Natural Earth (public domain).

## Command Line Options

```
Options:
      --serve                        Run as API server
      --precompute <DIR>             Generate the static site data bundle into DIR
      --locations <PATH>             Locations CSV used by --precompute and /api/search [default: backend/data/locations.csv]
      --map-tiles <PATH>             Map tiles CSV used by --precompute [default: backend/data/map_tiles.csv]
      --port <PORT>                  Port to run the API server on [default: 3000]
      --host <HOST>                  Host address to bind the API server to (use 0.0.0.0 to allow LAN access) [default: 127.0.0.1]
      --db-path <DB_PATH>            Database file path [default: tireswap.db]
      --update-db                    Update the database with latest weather station and climate data
      --full-refresh                 With --update-db, re-download every year in the analysis window
      --latitude <LATITUDE>          Latitude of the location to analyze
      --longitude <LONGITUDE>        Longitude of the location to analyze
  -n, --num-stations <NUM_STATIONS>  Number of nearest stations to consider for analysis [default: 5]
      --create-token <NAME>          Create a public client token and print it once
      --token-rate-limit <N>         Requests per minute for --create-token [default: 60]
      --list-tokens                  List public client tokens
      --revoke-token <NAME>          Revoke a public client token by name
  -h, --help                         Print help
```

### Options Details

- **`--serve`**: Run the application as a REST API server
- **`--precompute`**: Generate the static site bundle (location index plus one recommendation per location) into the given directory; used by the site build
- **`--locations`**: Locations CSV for `--precompute` and the API server's `/api/search` (default `backend/data/locations.csv`)
- **`--map-tiles`**: Map tiles CSV for `--precompute` (default `backend/data/map_tiles.csv`)
- **`--port`**: Specify the port for the API server (default: 3000)
- **`--host`**: Host address to bind the API server to (default: `127.0.0.1`; use `0.0.0.0` only when LAN access is needed)
- **`--db-path`**: Path to the SQLite database file (default: tireswap.db)
- **`--update-db`**: Fetches and stores weather station and climate data. Run this once initially, then periodically to refresh data. Only data that is new since the last run is downloaded. Requests that time out, lose the connection, or get a 429 or 5xx answer are retried: the station list up to 5 times, each year of temperatures up to 3 times. The command exits with an error if the station list cannot be downloaded, or once more than 1% of the temperature downloads (and more than 5) have failed.
- **`--full-refresh`**: Use with `--update-db` to ignore the recorded fetch state and download every year in the analysis window again.
- **`--latitude`**: Latitude coordinate of your location (decimal degrees) - **Required** for CLI analysis
- **`--longitude`**: Longitude coordinate of your location (decimal degrees, negative for western hemisphere) - **Required** for CLI analysis
- **`-n, --num-stations`**: How many nearby stations to include in the analysis (more stations = broader regional average)
- **`--create-token`**: Create a named public client token, print the plaintext once, and store only its SHA-256 hash
- **`--token-rate-limit`**: Per-minute request budget for the token created by `--create-token` (default: 60)
- **`--list-tokens`**: List token names, limits, creation time, and revocation status
- **`--revoke-token`**: Revoke an active token by name

## Database

The tool creates a SQLite database file named `tireswap.db` in the backend directory. This file contains:
- **stations**: Weather station information (ID, name, coordinates, elevation, last observation date)
- **yearly_data**: Per-station, per-year tire swap dates computed from daily observations (the source for the aggregates)
- **year_fetches**: Which station-years have already been downloaded, and when
- **data**: Latest recommendation aggregate per station (six-year average)
- **client_tokens**: Public client tokens as SHA-256 hashes with per-minute rate limits and revocation timestamps

To reset the database, simply delete the file and run `--update-db` again:

```bash
rm tireswap.db
cargo run -- --update-db
```

## Project Structure

```
backend/
├── Cargo.toml              # Rust dependencies and project configuration
├── API.md                  # REST API documentation
├── test_api.sh            # API testing script
├── src/
│   ├── main.rs            # Main entry point, CLI interface, and server setup
│   ├── api.rs             # REST API routes and handlers
│   ├── auth.rs            # Public client tokens and per-token rate limiting
│   ├── aggregator.rs      # Data fetching from Environment Canada API
│   ├── db.rs              # Database operations and schema (thread-safe)
│   ├── nearest.rs         # KD-tree spatial search for finding nearest stations
│   └── analyzer.rs        # Tire swap recommendation analyzer
└── tireswap.db           # SQLite database (created on first run)
```

## Modules

### `api`
Provides REST API endpoints using the Axum web framework. Handles HTTP requests for health checks and tire swap recommendations.

### `analyzer`
Provides the `Analyzer` struct which takes a location (latitude/longitude) and calculates optimal tire change dates by:
- Finding the k-nearest weather stations
- Collecting climate data from each station
- Computing average dates across all stations

### `aggregator`
Handles all API communication with Environment Canada to fetch station lists and climate data.

### `db`
Manages SQLite database operations including schema initialization and CRUD operations for stations and climate data.

### `nearest`
Implements efficient spatial search using KD-tree data structure to quickly find closest weather stations to any location. When the elevation of the location is known, stations more than 300 m above it are skipped and the next closest ones are used.

## Dependencies
See [Cargo.toml](Cargo.toml) for the complete list.

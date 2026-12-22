# Tire Swap API Documentation

## Overview

The Tire Swap API provides endpoints to get optimal tire swap dates based on weather station data and climate analysis for any location.

## Authentication and Rate Limiting

`GET /health` is public. Every endpoint under `/api/*` requires a public client token:

```
Authorization: Bearer <token>
```

There are no user accounts: a token only identifies and limits a client. Tokens are opaque (`ts_` followed by 64 hex characters) and stored in SQLite as SHA-256 hashes, so the plaintext is shown only once, when the token is created.

### Managing tokens

Token commands operate on the database (`--db-path`, default `tireswap.db`) and exit:

```bash
# Create a token named "web" with the default limit of 60 requests per minute
cargo run -- --create-token web

# Create a token with a custom per-minute limit
cargo run -- --create-token staging --token-rate-limit 10

# List tokens (names, limits, created/revoked timestamps; never token values)
cargo run -- --list-tokens

# Revoke a token by name (effective immediately; the row is kept for audit)
cargo run -- --revoke-token web
```

The frontend sends its token from `VITE_API_TOKEN` as a bearer header (see `frontend/src/api/client.ts`).

### Rate limiting

Each token has its own fixed one-minute request budget, set when the token is created. Exceeding it returns `429 Too Many Requests` with a `Retry-After` header (seconds). Successful and throttled responses carry:

| Header | Description |
|--------|-------------|
| `X-RateLimit-Limit` | Requests allowed per minute for the token |
| `X-RateLimit-Remaining` | Requests left in the current window |
| `Retry-After` | Seconds until the window resets (only on `429`) |

Rate limit counters are in memory, so they reset on restart and are per instance. Failed authentication does not consume budget.

**Missing/invalid token response (`401 Unauthorized`)**, includes `WWW-Authenticate: Bearer`:

```json
{
  "error": {
    "code": "UNAUTHORIZED",
    "message": "Missing or invalid API token",
    "details": "Provide 'Authorization: Bearer <token>'. Create a token with: backend --create-token <name>"
  }
}
```

**Over-limit response (`429 Too Many Requests`)**:

```json
{
  "error": {
    "code": "RATE_LIMITED",
    "message": "Rate limit exceeded",
    "details": "Token is limited to 60 requests per minute; retry in 23 seconds"
  }
}
```

## Base URL

When running locally: `http://localhost:3000`

## Starting the Server

```bash
# Start the API server on default port (3000)
cargo run -- --serve

# Start on a custom port
cargo run -- --serve --port 8080

# Allow access from the local network (not recommended for development)
cargo run -- --serve --host 0.0.0.0

# Use a custom database file
cargo run -- --serve --db-path /path/to/custom.db
```

By default the server binds `127.0.0.1` (local machine only). Use `--host` to override the bind address if LAN access is needed.

## Endpoints

### Health Check

Check if the API server is running.

**Endpoint:** `GET /health`

**Response:**
```json
{
  "status": "ok",
  "service": "tireswap-api"
}
```

**Example:**
```bash
curl http://localhost:3000/health
```

---

### Get Optimal Tire Swap Dates

Get recommended tire swap dates for a specific location based on historical weather data from nearby weather stations.

**Endpoint:** `GET /api/optimal-dates`

**Query Parameters:**

| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `latitude` | float | Yes | - | Latitude of the location (-90 to 90) |
| `longitude` | float | Yes | - | Longitude of the location (-180 to 180) |
| `num_stations` | integer | No | 5 | Number of nearest weather stations to analyze (1-20 recommended) |

**Response:**

```json
{
  "latitude": 43.7,
  "longitude": -79.4,
  "switch_to_summer": "April 15",
  "switch_to_winter": "October 25",
  "stations_analyzed": 5,
  "stations": {
    "requested": 5,
    "returned": 5,
    "list": [
      { "id": 4607, "name": "TORONTO CITY", "distance_km": 3.2 }
    ],
    "distance_km": { "min": 3.2, "avg": 12.8, "max": 25.4 }
  },
  "quality": {
    "summer": {
      "stations_with_data": 4,
      "coverage_pct": 80.0
    },
    "winter": {
      "stations_with_data": 5,
      "coverage_pct": 100.0
    },
    "data_years": {
      "min_span_years": 8,
      "avg_span_years": 12.4,
      "max_span_years": 19
    },
    "outliers": [
      {
        "season": "summer",
        "year": 2021,
        "date": "May 29",
        "deviation_days": 26,
        "stations_affected": 1
      }
    ]
  },
  "years": [
    { "year": 2026, "switch_to_summer": "April 12", "switch_to_winter": "November 2" },
    { "year": 2025, "switch_to_summer": "April 18", "switch_to_winter": null }
  ]
}
```

**Response Fields:**

- `latitude`: The latitude of the queried location
- `longitude`: The longitude of the queried location
- `switch_to_summer`: Recommended date to switch to summer tires (null if no data available)
- `switch_to_winter`: Recommended date to switch to winter tires (null if no data available)
- `stations_analyzed`: Number of weather stations used in the analysis
- `stations`: Station metadata including list and distance summary
- `quality`: Coverage and data-quality metrics
- `quality.outliers`: Outlier years left out of the recommendation, collapsed by season and year. Each entry has `season` (`summer` or `winter`), `year`, `date` (the excluded year's switch date, "Month Day"), `deviation_days` (signed days from that station's typical date, positive means later) and `stations_affected`. Empty when no outliers were excluded.
- `years`: Swap dates for each year of the six-year window, newest first, averaged across the stations with the same distance weights. Outlier years are included, because this describes what happened. A season is null when fewer than half the stations have a date for it.

**Outlier handling:** for each station and season, yearly switch dates that are more than 21 calendar days from the station median are excluded from the typical date when at least four years are available and at least three remain. The excluded years are reported in `quality.outliers` so the recommendation reflects a typical year while the unusual ones stay visible.

**Switch definitions and station weighting:** a station-year switches to summer on the day after the last day in the first half of the year whose trailing 7-day mean temperature is below 7°C, and to winter on the first day from July onwards whose trailing 7-day mean is below 7°C (windows need at least 5 observed days). The location recommendation averages the stations' typical dates weighted by `1 / (distance_km + 25)`, so closer stations count more while nearby stations stay roughly balanced.

**Station elevation:** when the coordinates match a location returned by `/api/search`, stations more than 300 m above it are skipped and the next closest ones are used. For any other coordinates the elevation is unknown, so every station counts.

**Example Requests:**

```bash
# Toronto, Ontario
curl -H "Authorization: Bearer $TIRESWAP_TOKEN" \
  "http://localhost:3000/api/optimal-dates?latitude=43.7&longitude=-79.4"

# Vancouver, BC (using 10 stations)
curl -H "Authorization: Bearer $TIRESWAP_TOKEN" \
  "http://localhost:3000/api/optimal-dates?latitude=49.28&longitude=-123.12&num_stations=10"

# Montreal, Quebec
curl -H "Authorization: Bearer $TIRESWAP_TOKEN" \
  "http://localhost:3000/api/optimal-dates?latitude=45.5&longitude=-73.6"
```

**Error Response:**

If an error occurs, the API returns an error response:

```json
{
  "error": {
    "code": "ANALYSIS_FAILED",
    "message": "Analysis failed",
    "details": "Optional low-level error details"
  }
}
```

**HTTP Status Codes:**

- `200 OK`: Successful request
- `400 Bad Request`: Invalid query parameters
- `401 Unauthorized`: Missing, malformed, unknown, or revoked bearer token
- `429 Too Many Requests`: Token's per-minute rate limit exceeded (see `Retry-After`)
- `500 Internal Server Error`: Server error (e.g., database error, analysis failure)

**Error Codes:**

- `INVALID_QUERY`: Invalid query parameters
- `UNAUTHORIZED`: Missing or invalid API token
- `RATE_LIMITED`: Token is over its per-minute request limit
- `ANALYSIS_FAILED`: Analyzer or data processing failure
- `INTERNAL_ERROR`: Unexpected internal error

---

### Search For City Or Canadian Postal Code

Resolve a city name or Canadian postal code to coordinates and basic location metadata by matching against the GeoNames index in `backend/data/locations.csv` and `backend/data/postal_towns.csv` (the same files the static build uses). No external geocoding service is called.

**Endpoint:** `GET /api/search`

**Query Parameters:**

| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `query` | string | Yes | - | City name, `City, PROVINCE`, or Canadian postal code, full or at least the first three characters (e.g., `Toronto`, `Montreal, QC`, `M5V 2T6`, `N0R`) |

**Response:**

```json
{
  "query": "Toronto",
  "normalized_query": "toronto",
  "results": [
    {
      "city": "Toronto",
      "province": "ON",
      "lat": 43.65333,
      "lon": -79.38389,
      "source": "geonames",
      "data_id": "c-6167865"
    }
  ]
}
```

**Response Fields:**

- `query`: The original query string
- `normalized_query`: Query form used for matching (folded lowercase city name, or the postal code in capitals without spaces)
- `results`: Matching locations (up to 10 cities, ranked by match quality then population; postal codes return the towns they belong to, best match first)
- `city`: City name, or the area description where a postal area has no listed town nearby
- `province`: Two-letter province or territory code
- `postal_code`: First three characters, only on those postal area entries; omitted for cities
- `lat`: Latitude
- `lon`: Longitude
- `source`: Always `geonames`
- `data_id`: GeoNames location id from `backend/data/locations.csv`

**Matching Rules:**

- Postal codes: 3-character FSA or 6-character full code, case and spaces ignored; resolved to the FSA centroid.
- City names: accent-insensitive (`Montreal` matches `Montréal`), exact match ranks ahead of prefix, word-prefix, and substring matches; `City, ON` and `City ON` forms filter by province.

**Example Requests:**

```bash
# City lookup
curl -H "Authorization: Bearer $TIRESWAP_TOKEN" \
  "http://localhost:3000/api/search?query=Toronto"

# Postal code lookup
curl -H "Authorization: Bearer $TIRESWAP_TOKEN" \
  "http://localhost:3000/api/search?query=M5V%202T6"
```

**Error Response:**

```json
{
  "error": {
    "code": "NOT_FOUND",
    "message": "No results found for query",
    "details": "Try a different city or Canadian postal code"
  }
}
```

**HTTP Status Codes:**

- `200 OK`: Successful request
- `400 Bad Request`: Invalid query (missing/empty)
- `401 Unauthorized`: Missing, malformed, unknown, or revoked bearer token
- `404 Not Found`: No matching location
- `429 Too Many Requests`: Token's per-minute rate limit exceeded (see `Retry-After`)

**Error Codes:**

- `INVALID_QUERY`: Missing/empty query parameter
- `UNAUTHORIZED`: Missing or invalid API token
- `RATE_LIMITED`: Token is over its per-minute request limit
- `NOT_FOUND`: No results for the query

**Data Notes:**

- Locations come from `backend/data/locations.csv` (GeoNames, CC BY 4.0), loaded at server startup. Use `--locations <PATH>` to point the server at another file.
- Results are computed in memory per request; there is no upstream call and no response cache.

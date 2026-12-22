use axum::{
    Router,
    extract::{Query, State},
    http::{Method, StatusCode, header},
    middleware,
    response::{IntoResponse, Json},
    routing::get,
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tower_http::cors::{Any, CorsLayer};

use crate::analyzer::{Analyzer, Recommendation};
use crate::auth::{RateLimiter, require_api_token};
use crate::db::Database;
use crate::precompute::{LocationInput, PostalTowns};
use crate::search::{self, SearchError};

/// Application state shared across all handlers
#[derive(Clone)]
pub struct AppState {
    pub db: Arc<Database>,
    /// GeoNames locations (`--locations`) searched by `GET /api/search`.
    pub locations: Arc<Vec<LocationInput>>,
    /// Towns for each postal code (`--postal-towns`).
    pub postal_towns: Arc<PostalTowns>,
    /// Per-token rate limit buckets for the `/api/*` routes.
    pub rate_limiter: Arc<RateLimiter>,
}

/// Query parameters for the optimal dates endpoint
#[derive(Debug, Deserialize)]
pub struct OptimalDatesQuery {
    /// Latitude of the location
    latitude: f64,
    /// Longitude of the location
    longitude: f64,
    /// Number of nearest stations to consider (default: 5)
    #[serde(default = "default_num_stations")]
    num_stations: usize,
}

fn default_num_stations() -> usize {
    5
}

/// Response body for optimal dates
#[derive(Debug, Serialize)]
pub struct OptimalDatesResponse {
    pub latitude: f64,
    pub longitude: f64,
    pub switch_to_summer: Option<String>,
    pub switch_to_winter: Option<String>,
    pub stations_analyzed: usize,
    pub stations: StationMeta,
    pub quality: QualitySummary,
    /// Swap dates of each year in the analysis window, newest first.
    pub years: Vec<YearSummary>,
}

impl From<Recommendation> for OptimalDatesResponse {
    fn from(rec: Recommendation) -> Self {
        let station_list: Vec<StationSummary> = rec
            .stations
            .iter()
            .map(|station| StationSummary {
                id: station.id,
                name: station.name.clone(),
                distance_km: station.distance_km,
            })
            .collect();

        let distance_km = calculate_distance_summary(&rec.stations);
        let stations_returned = rec.stations.len();
        let summer_coverage =
            calculate_coverage_pct(rec.summer_stations_with_data, stations_returned);
        let winter_coverage =
            calculate_coverage_pct(rec.winter_stations_with_data, stations_returned);
        let outliers = rec
            .outliers
            .iter()
            .map(|outlier| OutlierSummary {
                season: outlier.season.as_str().to_string(),
                year: outlier.year,
                date: outlier.date.clone(),
                deviation_days: outlier.deviation_days,
                stations_affected: outlier.stations_affected,
            })
            .collect();
        let years = rec
            .years
            .into_iter()
            .map(|year| YearSummary {
                year: year.year,
                switch_to_summer: year.switch_to_summer,
                switch_to_winter: year.switch_to_winter,
            })
            .collect();

        Self {
            latitude: rec.latitude,
            longitude: rec.longitude,
            switch_to_summer: rec.switch_to_summer,
            switch_to_winter: rec.switch_to_winter,
            stations_analyzed: rec.stations_analyzed,
            stations: StationMeta {
                requested: rec.stations_requested,
                returned: stations_returned,
                list: station_list,
                distance_km,
            },
            quality: QualitySummary {
                summer: SeasonalQuality {
                    stations_with_data: rec.summer_stations_with_data,
                    coverage_pct: summer_coverage,
                },
                winter: SeasonalQuality {
                    stations_with_data: rec.winter_stations_with_data,
                    coverage_pct: winter_coverage,
                },
                data_years: DataYearsSummary {
                    min_span_years: rec.data_years.min_span_years,
                    avg_span_years: rec.data_years.avg_span_years,
                    max_span_years: rec.data_years.max_span_years,
                },
                outliers,
            },
            years,
        }
    }
}

/// Error response body
#[derive(Debug, Serialize)]
pub struct ErrorResponse {
    pub error: ErrorBody,
}

#[derive(Debug, Serialize)]
pub struct ErrorBody {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SearchQuery {
    pub query: String,
}

#[derive(Debug, Serialize, Clone)]
pub struct SearchResponse {
    pub query: String,
    pub normalized_query: String,
    pub results: Vec<LocationResult>,
}

#[derive(Debug, Serialize, Clone)]
pub struct LocationResult {
    pub city: Option<String>,
    pub province: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub postal_code: Option<String>,
    pub lat: f64,
    pub lon: f64,
    /// Always "geonames": matches come from the local locations index.
    pub source: String,
    /// GeoNames location id from `backend/data/locations.csv`.
    pub data_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct StationMeta {
    pub requested: usize,
    pub returned: usize,
    pub list: Vec<StationSummary>,
    pub distance_km: DistanceSummary,
}

#[derive(Debug, Serialize)]
pub struct StationSummary {
    pub id: i64,
    pub name: String,
    pub distance_km: f64,
}

#[derive(Debug, Serialize)]
pub struct DistanceSummary {
    pub min: Option<f64>,
    pub avg: Option<f64>,
    pub max: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct QualitySummary {
    pub summer: SeasonalQuality,
    pub winter: SeasonalQuality,
    pub data_years: DataYearsSummary,
    pub outliers: Vec<OutlierSummary>,
}

#[derive(Debug, Serialize)]
pub struct YearSummary {
    pub year: i64,
    pub switch_to_summer: Option<String>,
    pub switch_to_winter: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct SeasonalQuality {
    pub stations_with_data: usize,
    pub coverage_pct: f64,
}

#[derive(Debug, Serialize)]
pub struct OutlierSummary {
    pub season: String,
    pub year: i64,
    pub date: String,
    pub deviation_days: i64,
    pub stations_affected: usize,
}

#[derive(Debug, Serialize)]
pub struct DataYearsSummary {
    pub min_span_years: Option<i64>,
    pub avg_span_years: Option<f64>,
    pub max_span_years: Option<i64>,
}

fn calculate_distance_summary(stations: &[crate::nearest::StationWithDistance]) -> DistanceSummary {
    if stations.is_empty() {
        return DistanceSummary {
            min: None,
            avg: None,
            max: None,
        };
    }

    let mut min = f64::INFINITY;
    let mut max = 0.0;
    let mut sum = 0.0;

    for station in stations {
        let distance = station.distance_km;
        if distance < min {
            min = distance;
        }
        if distance > max {
            max = distance;
        }
        sum += distance;
    }

    DistanceSummary {
        min: Some(min),
        avg: Some(sum / stations.len() as f64),
        max: Some(max),
    }
}

fn calculate_coverage_pct(stations_with_data: usize, stations_returned: usize) -> f64 {
    if stations_returned == 0 {
        0.0
    } else {
        (stations_with_data as f64 / stations_returned as f64) * 100.0
    }
}

pub(crate) fn error_response(
    status: StatusCode,
    code: &str,
    message: &str,
    details: Option<String>,
) -> (StatusCode, Json<ErrorResponse>) {
    (
        status,
        Json(ErrorResponse {
            error: ErrorBody {
                code: code.to_string(),
                message: message.to_string(),
                details,
            },
        }),
    )
}

/// Handler for GET /api/optimal-dates
///
/// Returns optimal tire swap dates for a given location
///
/// Query parameters:
/// - latitude: f64 (required)
/// - longitude: f64 (required)
/// - num_stations: usize (optional, default: 5)
async fn get_optimal_dates(
    State(state): State<AppState>,
    Query(query): Query<OptimalDatesQuery>,
) -> Result<Json<OptimalDatesResponse>, (StatusCode, Json<ErrorResponse>)> {
    let mut violations = Vec::new();
    if !(-90.0..=90.0).contains(&query.latitude) {
        violations.push("latitude must be between -90 and 90".to_string());
    }
    if !(-180.0..=180.0).contains(&query.longitude) {
        violations.push("longitude must be between -180 and 180".to_string());
    }
    if !(1..=20).contains(&query.num_stations) {
        violations.push("num_stations must be between 1 and 20".to_string());
    }
    if !violations.is_empty() {
        return Err(error_response(
            StatusCode::BAD_REQUEST,
            "INVALID_QUERY",
            "Invalid query parameters",
            Some(violations.join("; ")),
        ));
    }

    // Create analyzer
    let analyzer = Analyzer::new(&state.db).map_err(|e| {
        error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "INTERNAL_ERROR",
            "Failed to create analyzer",
            Some(e.to_string()),
        )
    })?;

    // Search results carry the exact coordinates of a listed place, so its height is
    // known. For any other point every station counts.
    let elevation_m = state
        .locations
        .iter()
        .find(|loc| loc.lat == query.latitude && loc.lon == query.longitude)
        .and_then(|loc| loc.elevation);

    // Analyze the location
    let recommendation = analyzer
        .analyze(
            query.latitude,
            query.longitude,
            elevation_m,
            query.num_stations,
        )
        .map_err(|e| {
            error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "ANALYSIS_FAILED",
                "Analysis failed",
                Some(e.to_string()),
            )
        })?;

    Ok(Json(recommendation.into()))
}

/// Handler for GET /api/search
///
/// Returns coordinates and location metadata for a city or Canadian postal code
/// by matching against the committed GeoNames index.
async fn get_search(
    State(state): State<AppState>,
    Query(query): Query<SearchQuery>,
) -> Result<Json<SearchResponse>, (StatusCode, Json<ErrorResponse>)> {
    let outcome = search::search(&state.locations, &state.postal_towns, &query.query).map_err(
        |err| match err {
            SearchError::InvalidQuery(details) => error_response(
                StatusCode::BAD_REQUEST,
                "INVALID_QUERY",
                "Invalid query parameters",
                Some(details),
            ),
            SearchError::NoResults => error_response(
                StatusCode::NOT_FOUND,
                "NOT_FOUND",
                "No results found for query",
                Some("Try a different city or Canadian postal code".to_string()),
            ),
        },
    )?;

    let results = outcome
        .results
        .iter()
        .map(|loc| {
            let postal_code = {
                let trimmed = loc.postal_code.trim();
                if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed.to_uppercase())
                }
            };
            LocationResult {
                city: Some(loc.city.clone()),
                province: Some(loc.province.clone()),
                postal_code,
                lat: loc.lat,
                lon: loc.lon,
                source: "geonames".to_string(),
                data_id: Some(loc.id.clone()),
            }
        })
        .collect();

    Ok(Json(SearchResponse {
        query: query.query,
        normalized_query: outcome.normalized_query,
        results,
    }))
}

/// Fallback for unmatched paths under `/api`, shaped like the rest of the API.
async fn api_not_found() -> impl IntoResponse {
    error_response(
        StatusCode::NOT_FOUND,
        "NOT_FOUND",
        "Unknown API endpoint",
        None,
    )
}

/// Health check endpoint
async fn health_check() -> impl IntoResponse {
    Json(serde_json::json!({
        "status": "ok",
        "service": "tireswap-api"
    }))
}

/// Create the API router with all routes
///
/// `/health` stays public; every `/api/*` route requires a valid client token
/// (`Authorization: Bearer <token>`) and is throttled per token.
pub fn create_router(state: AppState) -> Router {
    let api_routes = Router::new()
        .route("/optimal-dates", get(get_optimal_dates))
        .route("/search", get(get_search))
        // An explicit fallback keeps unknown /api/* paths inside this nested
        // router, so the auth layer below also runs for them (and for 405s)
        // instead of falling through to the outer router's unauthenticated 404.
        .fallback(api_not_found)
        .layer(middleware::from_fn_with_state(
            state.clone(),
            require_api_token,
        ));

    Router::new()
        .route("/health", get(health_check))
        .nest("/api", api_routes)
        .layer(
            CorsLayer::new()
                .allow_origin(Any)
                .allow_methods([Method::GET])
                // Authorization must be listed explicitly: the Fetch spec does
                // not treat a wildcard as covering it.
                .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE]),
        )
        .with_state(state)
}

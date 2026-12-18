use axum::{body::Body, http::Request};
use serde_json::Value;
use tower::util::ServiceExt;

use backend::api::{AppState, create_router};
use backend::auth::{RateLimiter, hash_token};
use backend::db::Database;

const TEST_TOKEN: &str = "ts_optimal_dates_test_token";

fn build_app(db: Database) -> axum::Router {
    let state = AppState {
        db: std::sync::Arc::new(db),
        geocode_client: reqwest::Client::new(),
        geocode_cache: std::sync::Arc::new(std::sync::Mutex::new(std::collections::HashMap::new())),
        google_base_url: "http://127.0.0.1".to_string(),
        nominatim_base_url: "http://127.0.0.1".to_string(),
        geocode_api_key: None,
        rate_limiter: std::sync::Arc::new(RateLimiter::new()),
    };
    create_router(state)
}

fn authorized_request(uri: &str) -> Request<Body> {
    Request::builder()
        .uri(uri)
        .header("authorization", format!("Bearer {}", TEST_TOKEN))
        .body(Body::empty())
        .unwrap()
}

#[tokio::test]
async fn optimal_dates_reports_excluded_outlier_years() {
    let db = Database::new_in_memory().unwrap();
    db.initialize_schema().unwrap();
    db.create_client_token("tests", &hash_token(TEST_TOKEN), 60)
        .unwrap();

    db.insert_station(1, &"Station 1".to_string(), -79.4, 43.7, None, None)
        .unwrap();
    db.insert_station(2, &"Station 2".to_string(), -79.5, 43.8, None, None)
        .unwrap();

    db.upsert_data(
        1,
        2026,
        Some("2023-05-02"),
        Some("2023-10-20"),
        Some(
            r#"[{"season":"summer","year":2021,"date":"2021-05-29","deviation_days":26},{"season":"winter","year":2025,"date":"2025-10-08","deviation_days":-22}]"#,
        ),
    )
    .unwrap();
    db.upsert_data(2, 2026, Some("2023-05-04"), Some("2023-10-22"), None)
        .unwrap();

    let app = build_app(db);
    let response = app
        .oneshot(authorized_request(
            "/api/optimal-dates?latitude=43.7&longitude=-79.4",
        ))
        .await
        .unwrap();

    assert_eq!(response.status(), 200);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let json: Value = serde_json::from_slice(&body).unwrap();

    let outliers = json["quality"]["outliers"].as_array().unwrap();
    assert_eq!(outliers.len(), 2);
    assert_eq!(outliers[0]["season"], "summer");
    assert_eq!(outliers[0]["year"], 2021);
    assert_eq!(outliers[0]["date"], "May 29");
    assert_eq!(outliers[0]["deviation_days"], 26);
    assert_eq!(outliers[0]["stations_affected"], 1);
    assert_eq!(outliers[1]["season"], "winter");
    assert_eq!(outliers[1]["year"], 2025);
    assert_eq!(outliers[1]["date"], "October 8");
    assert_eq!(outliers[1]["deviation_days"], -22);
    assert_eq!(outliers[1]["stations_affected"], 1);
}

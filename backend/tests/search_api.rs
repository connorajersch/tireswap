use axum::{body::Body, http::Request};
use httpmock::MockServer;
use serde_json::Value;
use tower::util::ServiceExt;

use backend::api::{AppState, create_router};
use backend::auth::{RateLimiter, hash_token};
use backend::db::Database;

/// Plaintext token seeded into the test database for every request.
const TEST_TOKEN: &str = "ts_search_api_test_token";

fn build_state(base_url: String) -> AppState {
    build_state_with(base_url.clone(), base_url, Some("test-key".to_string()))
}

fn build_state_with(
    google_base_url: String,
    nominatim_base_url: String,
    api_key: Option<String>,
) -> AppState {
    let db = Database::new_in_memory().expect("db init");
    db.initialize_schema().expect("schema init");
    db.create_client_token("tests", &hash_token(TEST_TOKEN), 60)
        .expect("seed token");

    AppState {
        db: std::sync::Arc::new(db),
        geocode_client: reqwest::Client::new(),
        geocode_cache: std::sync::Arc::new(std::sync::Mutex::new(std::collections::HashMap::new())),
        google_base_url,
        nominatim_base_url,
        geocode_api_key: api_key,
        rate_limiter: std::sync::Arc::new(RateLimiter::new()),
    }
}

fn authorized_request(uri: &str) -> Request<Body> {
    Request::builder()
        .uri(uri)
        .header("authorization", format!("Bearer {}", TEST_TOKEN))
        .body(Body::empty())
        .unwrap()
}

#[tokio::test]
async fn search_city_success() {
    let server = MockServer::start();
    let _mock = server.mock(|when, then| {
        when.method("GET")
            .path("/maps/api/geocode/json")
            .query_param("address", "Toronto, Canada")
            .query_param("components", "country:CA")
            .query_param("region", "ca")
            .query_param("key", "test-key");
        then.status(200)
            .header("content-type", "application/json")
            .body(
                r#"{
                    "status": "OK",
                    "results": [{
                        "geometry": { "location": { "lat": 43.653226, "lng": -79.3831843 } },
                        "address_components": [
                            { "long_name": "Toronto", "types": ["locality", "political"] },
                            { "long_name": "Ontario", "types": ["administrative_area_level_1", "political"] },
                            { "long_name": "M5V 2T6", "types": ["postal_code"] }
                        ]
                    }]
                }"#,
            );
    });

    let app = create_router(build_state(server.url("")));
    let response = app
        .oneshot(authorized_request("/api/search?query=Toronto"))
        .await
        .unwrap();

    assert_eq!(response.status(), 200);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let json: Value = serde_json::from_slice(&body).unwrap();

    assert_eq!(json["normalized_query"], "Toronto");
    assert_eq!(json["results"][0]["city"], "Toronto");
    assert_eq!(json["results"][0]["province"], "Ontario");
    assert_eq!(json["results"][0]["postal_code"], "M5V 2T6");
    assert_eq!(json["results"][0]["source"], "google_maps");
}

#[tokio::test]
async fn search_postal_success() {
    let server = MockServer::start();
    let _mock = server.mock(|when, then| {
        when.method("GET")
            .path("/maps/api/geocode/json")
            .query_param("address", "M5V 2T6, Canada")
            .query_param("components", "country:CA|postal_code:M5V2T6")
            .query_param("region", "ca")
            .query_param("key", "test-key");
        then.status(200)
            .header("content-type", "application/json")
            .body(
                r#"{
                    "status": "OK",
                    "results": [{
                        "geometry": { "location": { "lat": 43.651070, "lng": -79.347015 } },
                        "address_components": [
                            { "long_name": "Toronto", "types": ["locality", "political"] },
                            { "long_name": "Ontario", "types": ["administrative_area_level_1", "political"] },
                            { "long_name": "M5V 2T6", "types": ["postal_code"] }
                        ]
                    }]
                }"#,
            );
    });

    let app = create_router(build_state(server.url("")));
    let response = app
        .oneshot(authorized_request("/api/search?query=M5V%202T6"))
        .await
        .unwrap();

    assert_eq!(response.status(), 200);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let json: Value = serde_json::from_slice(&body).unwrap();

    assert_eq!(json["normalized_query"], "M5V 2T6");
    assert_eq!(json["results"][0]["postal_code"], "M5V 2T6");
}

#[tokio::test]
async fn search_invalid_query() {
    let app = create_router(build_state("https://example.test".to_string()));
    let response = app
        .oneshot(authorized_request("/api/search?query=%20%20"))
        .await
        .unwrap();

    assert_eq!(response.status(), 400);
}

#[tokio::test]
async fn search_upstream_error_does_not_leak_api_key() {
    // Nothing listens on port 1, so the upstream request fails at the transport level.
    let app = create_router(build_state_with(
        "http://127.0.0.1:1".to_string(),
        "http://127.0.0.1:1".to_string(),
        Some("super-secret-key".to_string()),
    ));
    let response = app
        .oneshot(authorized_request("/api/search?query=Toronto"))
        .await
        .unwrap();

    assert_eq!(response.status(), 502);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let body = String::from_utf8(body.to_vec()).unwrap();
    assert!(
        !body.contains("super-secret-key"),
        "response leaked key: {body}"
    );
    assert!(!body.contains("key="), "response leaked key param: {body}");
}

#[tokio::test]
async fn search_falls_back_to_nominatim_without_api_key() {
    let server = MockServer::start();
    let mock = server.mock(|when, then| {
        when.method("GET")
            .path("/search")
            .query_param("q", "Toronto, Canada")
            .query_param("format", "json")
            .query_param("addressdetails", "1")
            .query_param("limit", "1")
            .query_param("countrycodes", "ca");
        then.status(200)
            .header("content-type", "application/json")
            .body(
                r#"[{
                    "lat": "43.653226",
                    "lon": "-79.3831843",
                    "address": {
                        "city": "Toronto",
                        "state": "Ontario",
                        "postcode": "M5V 2T6"
                    }
                }]"#,
            );
    });

    let app = create_router(build_state_with(
        "https://maps.googleapis.invalid".to_string(),
        server.url(""),
        None,
    ));
    let response = app
        .oneshot(authorized_request("/api/search?query=Toronto"))
        .await
        .unwrap();

    mock.assert();
    assert_eq!(response.status(), 200);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let json: Value = serde_json::from_slice(&body).unwrap();

    assert_eq!(json["normalized_query"], "Toronto");
    assert_eq!(json["results"][0]["city"], "Toronto");
    assert_eq!(json["results"][0]["province"], "Ontario");
    assert_eq!(json["results"][0]["postal_code"], "M5V 2T6");
    assert_eq!(json["results"][0]["source"], "nominatim");
}

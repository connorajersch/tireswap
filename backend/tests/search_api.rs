use axum::{body::Body, http::Request};
use serde_json::Value;
use std::sync::Arc;
use tower::util::ServiceExt;

use backend::api::{AppState, create_router};
use backend::auth::{RateLimiter, hash_token};
use backend::db::Database;
use backend::precompute::{parse_locations, parse_postal_towns};

/// Plaintext token seeded into the test database for every request.
const TEST_TOKEN: &str = "ts_search_api_test_token";

const LOCATIONS_CSV: &str = "id,city,province,postal_code,lat,lon,population\n\
c-6167865,Toronto,ON,,43.65333,-79.38389,2794356\n\
c-6077243,Montréal,QC,,45.50884,-73.58781,1762949\n\
c-6049429,Victoria,BC,,48.42843,-123.36564,289625\n\
c-6182962,Windsor,ON,,42.30008,-83.01654,229660\n\
c-6355193,Victoria Beach,MB,,50.70000,-96.53333,100\n\
f-m5v,Downtown Toronto,ON,M5V,43.6404,-79.3995,0\n";

const POSTAL_CSV: &str = "postal_code,location_ids\nM5V,c-6167865 f-m5v\n";

fn build_state() -> AppState {
    let db = Database::new_in_memory().expect("db init");
    db.initialize_schema().expect("schema init");
    db.create_client_token("tests", &hash_token(TEST_TOKEN), 60)
        .expect("seed token");

    let locations = parse_locations(LOCATIONS_CSV).expect("locations fixture");
    AppState {
        db: Arc::new(db),
        postal_towns: Arc::new(parse_postal_towns(POSTAL_CSV, &locations).expect("postal fixture")),
        locations: Arc::new(locations),
        rate_limiter: Arc::new(RateLimiter::new()),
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
    let app = create_router(build_state());
    let response = app
        .oneshot(authorized_request("/api/search?query=Toronto"))
        .await
        .unwrap();

    assert_eq!(response.status(), 200);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let json: Value = serde_json::from_slice(&body).unwrap();

    assert_eq!(json["normalized_query"], "toronto");
    assert_eq!(json["results"][0]["city"], "Toronto");
    assert_eq!(json["results"][0]["province"], "ON");
    assert_eq!(json["results"][0]["lat"], 43.65333);
    assert_eq!(json["results"][0]["lon"], -79.38389);
    assert_eq!(json["results"][0]["source"], "geonames");
    assert_eq!(json["results"][0]["data_id"], "c-6167865");
    assert!(json["results"][0].get("postal_code").is_none());
}

#[tokio::test]
async fn search_city_ignores_accents_and_honours_province() {
    let app = create_router(build_state());
    let response = app
        .oneshot(authorized_request("/api/search?query=Montreal%2C%20QC"))
        .await
        .unwrap();

    assert_eq!(response.status(), 200);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let json: Value = serde_json::from_slice(&body).unwrap();

    assert_eq!(json["normalized_query"], "montreal");
    assert_eq!(json["results"][0]["city"], "Montréal");
    assert_eq!(json["results"][0]["province"], "QC");
    assert_eq!(json["results"][0]["data_id"], "c-6077243");
}

#[tokio::test]
async fn search_city_prefix_ranks_by_population() {
    let app = create_router(build_state());
    let response = app
        .oneshot(authorized_request("/api/search?query=Vict"))
        .await
        .unwrap();

    assert_eq!(response.status(), 200);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let json: Value = serde_json::from_slice(&body).unwrap();

    let results = json["results"].as_array().unwrap();
    assert_eq!(results.len(), 2);
    assert_eq!(results[0]["city"], "Victoria");
    assert_eq!(results[1]["city"], "Victoria Beach");
}

#[tokio::test]
async fn search_postal_success() {
    let app = create_router(build_state());
    let response = app
        .oneshot(authorized_request("/api/search?query=M5V%202T6"))
        .await
        .unwrap();

    assert_eq!(response.status(), 200);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let json: Value = serde_json::from_slice(&body).unwrap();

    assert_eq!(json["normalized_query"], "M5V2T6");
    assert_eq!(json["results"].as_array().unwrap().len(), 2);
    assert_eq!(json["results"][0]["city"], "Toronto");
    assert_eq!(json["results"][0]["data_id"], "c-6167865");
    assert!(json["results"][0].get("postal_code").is_none());
    assert_eq!(json["results"][1]["postal_code"], "M5V");
    assert_eq!(json["results"][0]["source"], "geonames");
}

#[tokio::test]
async fn search_unknown_location_is_404() {
    for query in ["Atlantis", "M9W", "Toronto%2C%20BC"] {
        let app = create_router(build_state());
        let response = app
            .oneshot(authorized_request(&format!("/api/search?query={query}")))
            .await
            .unwrap();
        assert_eq!(response.status(), 404, "query: {query}");

        let body = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["error"]["code"], "NOT_FOUND", "query: {query}");
    }
}

#[tokio::test]
async fn search_invalid_query() {
    let app = create_router(build_state());
    let response = app
        .oneshot(authorized_request("/api/search?query=%20%20"))
        .await
        .unwrap();

    assert_eq!(response.status(), 400);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let json: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["error"]["code"], "INVALID_QUERY");
}

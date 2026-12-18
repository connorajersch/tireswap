use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use axum::{
    Router,
    body::Body,
    http::{HeaderMap, Request, StatusCode, header},
    response::Response,
};
use httpmock::MockServer;
use serde_json::Value;
use tower::util::ServiceExt;

use backend::api::{AppState, create_router};
use backend::auth::{RateLimiter, hash_token};
use backend::db::Database;

struct TestApp {
    app: Router,
    db: Arc<Database>,
}

impl TestApp {
    /// Build an app with no upstream configured; only use for requests that
    /// must be rejected before a handler runs.
    fn new() -> Self {
        Self::with_nominatim("http://127.0.0.1:1".to_string())
    }

    fn with_nominatim(nominatim_base_url: String) -> Self {
        let db = Database::new_in_memory().expect("db init");
        db.initialize_schema().expect("schema init");
        let db = Arc::new(db);
        let app = create_router(AppState {
            db: db.clone(),
            geocode_client: reqwest::Client::new(),
            geocode_cache: Arc::new(Mutex::new(HashMap::new())),
            google_base_url: "https://maps.googleapis.invalid".to_string(),
            nominatim_base_url,
            geocode_api_key: None,
            rate_limiter: Arc::new(RateLimiter::new()),
        });
        Self { app, db }
    }

    /// Seed a token and return its plaintext, storing only the hash.
    fn add_token(&self, name: &str, token: &str, limit_per_minute: i64) {
        self.db
            .create_client_token(name, &hash_token(token), limit_per_minute)
            .expect("seed token");
    }

    async fn send(&self, request: Request<Body>) -> Response {
        self.app.clone().oneshot(request).await.unwrap()
    }

    async fn get(&self, uri: &str) -> Response {
        self.send(Request::builder().uri(uri).body(Body::empty()).unwrap())
            .await
    }

    async fn get_with_token(&self, uri: &str, token: &str) -> Response {
        self.send(
            Request::builder()
                .uri(uri)
                .header(header::AUTHORIZATION, format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
    }
}

async fn response_json(response: Response) -> (StatusCode, HeaderMap, Value) {
    let status = response.status();
    let headers = response.headers().clone();
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let json = serde_json::from_slice(&body).unwrap_or(Value::Null);
    (status, headers, json)
}

fn mock_nominatim() -> MockServer {
    let server = MockServer::start();
    server.mock(|when, then| {
        when.method("GET")
            .path("/search")
            .query_param("q", "Toronto, Canada");
        then.status(200)
            .header("content-type", "application/json")
            .body(
                r#"[{
                    "lat": "43.653226",
                    "lon": "-79.3831843",
                    "address": { "city": "Toronto", "state": "Ontario" }
                }]"#,
            );
    });
    server
}

#[tokio::test]
async fn health_and_cors_preflight_work_without_token() {
    let test = TestApp::new();

    let health = test.get("/health").await;
    assert_eq!(health.status(), StatusCode::OK);

    // Browser preflight for a request carrying Authorization must succeed.
    let preflight = test
        .send(
            Request::builder()
                .method("OPTIONS")
                .uri("/api/search?query=Toronto")
                .header(header::ORIGIN, "http://localhost:5173")
                .header(header::ACCESS_CONTROL_REQUEST_METHOD, "GET")
                .header(header::ACCESS_CONTROL_REQUEST_HEADERS, "authorization")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(preflight.status(), StatusCode::OK);
    let allowed = preflight
        .headers()
        .get(header::ACCESS_CONTROL_ALLOW_HEADERS)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let allowed_headers: Vec<&str> = allowed.split(',').map(str::trim).collect();
    assert!(
        allowed_headers.contains(&"authorization"),
        "preflight must explicitly allow Authorization, got: {allowed}"
    );
}

#[tokio::test]
async fn unknown_api_paths_also_require_a_token() {
    let test = TestApp::new();
    test.add_token("web", "ts_valid_token", 60);

    for uri in ["/api/does-not-exist", "/api", "/api/search/"] {
        let response = test.get(uri).await;
        assert_eq!(
            response.status(),
            StatusCode::UNAUTHORIZED,
            "unauthenticated request to {uri} must be rejected"
        );
    }

    // With a valid token the router still reports the real 404.
    let response = test
        .get_with_token("/api/does-not-exist", "ts_valid_token")
        .await;
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn failed_authentication_does_not_consume_budget() {
    let server = mock_nominatim();
    let test = TestApp::with_nominatim(server.url(""));
    test.add_token("web", "ts_valid_token", 1);

    for _ in 0..5 {
        let response = test
            .get_with_token("/api/search?query=Toronto", "ts_wrong_token")
            .await;
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }

    let response = test
        .get_with_token("/api/search?query=Toronto", "ts_valid_token")
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response
            .headers()
            .get("x-ratelimit-remaining")
            .and_then(|value| value.to_str().ok()),
        Some("0")
    );
}

#[tokio::test]
async fn missing_authorization_header_returns_401() {
    let test = TestApp::new();
    let response = test.get("/api/search?query=Toronto").await;

    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    let www_auth = response
        .headers()
        .get(header::WWW_AUTHENTICATE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    assert_eq!(www_auth.as_deref(), Some("Bearer"));

    let (_, _, json) = response_json(response).await;
    assert_eq!(json["error"]["code"], "UNAUTHORIZED");
}

#[tokio::test]
async fn malformed_and_unknown_tokens_return_401() {
    let test = TestApp::new();
    test.add_token("web", "ts_known_token", 60);

    let cases: Vec<(&str, &str)> = vec![
        ("malformed-scheme", "Basic dXNlcjpwYXNz"),
        ("empty-bearer", "Bearer"),
        ("unknown-token", "Bearer ts_not_in_database"),
        ("raw-token-without-scheme", "ts_known_token"),
    ];

    for (label, header_value) in cases {
        let response = test
            .send(
                Request::builder()
                    .uri("/api/search?query=Toronto")
                    .header(header::AUTHORIZATION, header_value)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await;
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED, "case: {label}");
        let (_, _, json) = response_json(response).await;
        assert_eq!(json["error"]["code"], "UNAUTHORIZED", "case: {label}");
    }
}

#[tokio::test]
async fn auth_is_checked_before_query_validation() {
    let test = TestApp::new();
    // Invalid query without a token must still report the auth failure.
    let response = test.get("/api/search?query=%20%20").await;
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn valid_token_succeeds_and_reports_rate_limit_headers() {
    let server = mock_nominatim();
    let test = TestApp::with_nominatim(server.url(""));
    test.add_token("web", "ts_valid_token", 3);

    let response = test
        .get_with_token("/api/search?query=Toronto", "ts_valid_token")
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    let limit = response
        .headers()
        .get("x-ratelimit-limit")
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let remaining = response
        .headers()
        .get("x-ratelimit-remaining")
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    assert_eq!(limit.as_deref(), Some("3"));
    assert_eq!(remaining.as_deref(), Some("2"));
}

#[tokio::test]
async fn over_limit_returns_429_with_retry_after() {
    let server = mock_nominatim();
    let test = TestApp::with_nominatim(server.url(""));
    test.add_token("web", "ts_limited_token", 2);

    for attempt in 1..=2 {
        let response = test
            .get_with_token("/api/search?query=Toronto", "ts_limited_token")
            .await;
        assert_eq!(response.status(), StatusCode::OK, "attempt {attempt}");
    }

    let response = test
        .get_with_token("/api/search?query=Toronto", "ts_limited_token")
        .await;
    let status = response.status();
    let headers = response.headers().clone();
    let (_, _, json) = response_json(response).await;

    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(json["error"]["code"], "RATE_LIMITED");
    assert!(
        headers.get(header::WWW_AUTHENTICATE).is_none(),
        "429 must not ask the client to authenticate"
    );
    assert_eq!(
        headers
            .get("x-ratelimit-limit")
            .and_then(|value| value.to_str().ok()),
        Some("2")
    );
    assert_eq!(
        headers
            .get("x-ratelimit-remaining")
            .and_then(|value| value.to_str().ok()),
        Some("0")
    );
    let retry_after = headers
        .get(header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
        .expect("Retry-After header in seconds");
    assert!((1..=60).contains(&retry_after), "retry_after={retry_after}");
}

#[tokio::test]
async fn tokens_have_independent_buckets() {
    let server = mock_nominatim();
    let test = TestApp::with_nominatim(server.url(""));
    test.add_token("first", "ts_first_token", 1);
    test.add_token("second", "ts_second_token", 1);

    let first_ok = test
        .get_with_token("/api/search?query=Toronto", "ts_first_token")
        .await;
    assert_eq!(first_ok.status(), StatusCode::OK);
    let first_limited = test
        .get_with_token("/api/search?query=Toronto", "ts_first_token")
        .await;
    assert_eq!(first_limited.status(), StatusCode::TOO_MANY_REQUESTS);

    let second_ok = test
        .get_with_token("/api/search?query=Toronto", "ts_second_token")
        .await;
    assert_eq!(second_ok.status(), StatusCode::OK);
}

#[tokio::test]
async fn revoked_token_is_rejected() {
    let test = TestApp::new();
    test.add_token("web", "ts_revoked_token", 60);
    assert_eq!(test.db.revoke_client_token("web").unwrap(), 1);

    let response = test
        .get_with_token("/api/search?query=Toronto", "ts_revoked_token")
        .await;
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    let (_, _, json) = response_json(response).await;
    assert_eq!(json["error"]["code"], "UNAUTHORIZED");
}

#[tokio::test]
async fn rate_limited_response_has_json_error_shape_and_no_www_authenticate() {
    let server = mock_nominatim();
    let test = TestApp::with_nominatim(server.url(""));
    test.add_token("web", "ts_shape_token", 1);

    let _ = test
        .get_with_token("/api/search?query=Toronto", "ts_shape_token")
        .await;
    let response = test
        .get_with_token("/api/search?query=Toronto", "ts_shape_token")
        .await;
    let (status, headers, json) = response_json(response).await;

    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert!(headers.get(header::WWW_AUTHENTICATE).is_none());
    assert!(json["error"]["message"].is_string());
    assert!(json["error"]["details"].is_string());
}

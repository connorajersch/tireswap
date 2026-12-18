//! Public client token model and per-token rate limiting.
//!
//! TireSwap has no user accounts: clients authenticate with an opaque bearer
//! token that exists only to attribute and limit requests. Tokens are stored in
//! SQLite as SHA-256 hashes, so the database never holds a usable credential.

use std::collections::HashMap;
use std::fmt::Write as _;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::{
    extract::{Request, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use sha2::{Digest, Sha256};

use crate::api::{AppState, error_response};

/// Prefix that marks a string as a TireSwap client token.
pub const TOKEN_PREFIX: &str = "ts_";

/// Default per-token budget applied when creating tokens via the CLI.
pub const DEFAULT_RATE_LIMIT_PER_MINUTE: u32 = 60;

/// Length of the random portion of a token in bytes (64 hex characters).
const TOKEN_RANDOM_BYTES: usize = 32;

/// Generate a new opaque client token. The plaintext is shown to the operator
/// once; only its hash is persisted.
pub fn generate_token() -> Result<String, String> {
    let mut bytes = [0u8; TOKEN_RANDOM_BYTES];
    getrandom::getrandom(&mut bytes).map_err(|e| format!("failed to read random bytes: {}", e))?;
    Ok(format!("{}{}", TOKEN_PREFIX, hex_encode(&bytes)))
}

/// Hash a token for storage and lookup.
pub fn hash_token(token: &str) -> String {
    hex_encode(&Sha256::digest(token.as_bytes()))
}

fn hex_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        let _ = write!(&mut out, "{:02x}", byte);
    }
    out
}

/// Extract the token from an `Authorization` header value.
///
/// Accepts `Bearer <token>` with a case-insensitive scheme and optional
/// surrounding whitespace. Returns `None` for any other shape.
pub fn parse_bearer_token(header_value: &str) -> Option<&str> {
    let mut parts = header_value.split_whitespace();
    let scheme = parts.next()?;
    if !scheme.eq_ignore_ascii_case("bearer") {
        return None;
    }
    let token = parts.next()?;
    // Extra fields after the token are not a valid bearer credential.
    if parts.next().is_some() {
        return None;
    }
    Some(token)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RateLimitDecision {
    pub allowed: bool,
    pub limit: u32,
    pub remaining: u32,
    /// Seconds until the current window resets; zero when the request is allowed.
    pub retry_after_secs: u64,
}

struct Bucket {
    window_start: Instant,
    count: u32,
}

/// Fixed-window, per-token, in-memory rate limiter.
///
/// Single-instance by design; the plan is to move the buckets to a shared store
/// when the backend is scaled beyond one process.
pub struct RateLimiter {
    window: Duration,
    buckets: Mutex<HashMap<i64, Bucket>>,
}

impl Default for RateLimiter {
    fn default() -> Self {
        Self::new()
    }
}

impl RateLimiter {
    /// One-minute windows, the unit exposed in the API contract.
    pub fn new() -> Self {
        Self::with_window(Duration::from_secs(60))
    }

    pub fn with_window(window: Duration) -> Self {
        Self {
            window,
            buckets: Mutex::new(HashMap::new()),
        }
    }

    /// Record one request for `token_id` and decide whether it is allowed.
    pub fn check(&self, token_id: i64, limit: u32) -> RateLimitDecision {
        let now = Instant::now();
        let mut buckets = self
            .buckets
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        // Drop expired windows so revoked or idle tokens cannot accumulate.
        buckets.retain(|_, bucket| now.duration_since(bucket.window_start) < self.window);

        let bucket = buckets.entry(token_id).or_insert(Bucket {
            window_start: now,
            count: 0,
        });

        if now.duration_since(bucket.window_start) >= self.window {
            bucket.window_start = now;
            bucket.count = 0;
        }

        if bucket.count < limit {
            bucket.count += 1;
            RateLimitDecision {
                allowed: true,
                limit,
                remaining: limit - bucket.count,
                retry_after_secs: 0,
            }
        } else {
            let remaining_window = self
                .window
                .saturating_sub(now.duration_since(bucket.window_start));
            let retry_after_secs = ((remaining_window.as_millis() as u64).div_ceil(1000)).max(1);
            RateLimitDecision {
                allowed: false,
                limit,
                remaining: 0,
                retry_after_secs,
            }
        }
    }
}

fn unauthorized(details: Option<String>) -> Response {
    let (status, json) = error_response(
        StatusCode::UNAUTHORIZED,
        "UNAUTHORIZED",
        "Missing or invalid API token",
        details,
    );
    let mut response = (status, json).into_response();
    response
        .headers_mut()
        .insert(header::WWW_AUTHENTICATE, HeaderValue::from_static("Bearer"));
    response
}

fn insert_rate_limit_headers(headers: &mut HeaderMap, decision: &RateLimitDecision) {
    if let Ok(value) = HeaderValue::from_str(&decision.limit.to_string()) {
        headers.insert("x-ratelimit-limit", value);
    }
    if let Ok(value) = HeaderValue::from_str(&decision.remaining.to_string()) {
        headers.insert("x-ratelimit-remaining", value);
    }
}

/// Axum middleware guarding the `/api/*` routes.
///
/// Order: parse the bearer token, resolve it to an active client token, apply
/// that token's per-minute budget, then call the handler and attach rate limit
/// headers to the response. `/health` is deliberately not behind this layer.
pub async fn require_api_token(
    State(state): State<AppState>,
    request: Request,
    next: Next,
) -> Response {
    let header_value = match request.headers().get(header::AUTHORIZATION) {
        Some(value) => match value.to_str() {
            Ok(text) => Some(text),
            Err(_) => return unauthorized(Some("Authorization header is not valid text".into())),
        },
        None => None,
    };

    let token = match header_value.and_then(parse_bearer_token) {
        Some(token) => token,
        None => {
            return unauthorized(Some(
                "Provide 'Authorization: Bearer <token>'. Create a token with: backend --create-token <name>"
                    .into(),
            ));
        }
    };

    let token_hash = hash_token(token);
    let token_row = match state.db.find_active_client_token(&token_hash) {
        Ok(row) => row,
        Err(e) => {
            // Do not expose database error details to unauthenticated callers.
            eprintln!("Failed to look up API token: {}", e);
            let (status, json) = error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "INTERNAL_ERROR",
                "Failed to look up API token",
                None,
            );
            return (status, json).into_response();
        }
    };

    let (token_id, limit) = match token_row {
        Some((id, limit)) => (id, u32::try_from(limit.max(0)).unwrap_or(u32::MAX)),
        None => return unauthorized(Some("Token is unknown or has been revoked".into())),
    };

    let decision = state.rate_limiter.check(token_id, limit);
    if !decision.allowed {
        let (status, json) = error_response(
            StatusCode::TOO_MANY_REQUESTS,
            "RATE_LIMITED",
            "Rate limit exceeded",
            Some(format!(
                "Token is limited to {} requests per minute; retry in {} seconds",
                decision.limit, decision.retry_after_secs
            )),
        );
        let mut response = (status, json).into_response();
        insert_rate_limit_headers(response.headers_mut(), &decision);
        if let Ok(value) = HeaderValue::from_str(&decision.retry_after_secs.to_string()) {
            response.headers_mut().insert(header::RETRY_AFTER, value);
        }
        return response;
    }

    let mut response = next.run(request).await;
    insert_rate_limit_headers(response.headers_mut(), &decision);
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_bearer_token_accepts_bearer() {
        assert_eq!(parse_bearer_token("Bearer ts_abc123"), Some("ts_abc123"));
    }

    #[test]
    fn parse_bearer_token_is_case_insensitive_and_trims() {
        assert_eq!(
            parse_bearer_token("  bearer   ts_abc123  "),
            Some("ts_abc123")
        );
        assert_eq!(parse_bearer_token("BEARER ts_abc123"), Some("ts_abc123"));
    }

    #[test]
    fn parse_bearer_token_rejects_malformed_values() {
        assert_eq!(parse_bearer_token(""), None);
        assert_eq!(parse_bearer_token("Bearer"), None);
        assert_eq!(parse_bearer_token("Basic dXNlcjpwYXNz"), None);
        assert_eq!(parse_bearer_token("ts_abc123"), None);
        assert_eq!(parse_bearer_token("Bearer ts_abc123 extra"), None);
    }

    #[test]
    fn hash_token_matches_known_sha256_vector() {
        // NIST test vector for "abc".
        let expected = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert_eq!(hash_token("abc"), expected);
    }

    #[test]
    fn generate_token_has_prefix_length_and_uniqueness() {
        let first = generate_token().unwrap();
        let second = generate_token().unwrap();
        assert!(first.starts_with(TOKEN_PREFIX));
        assert_eq!(first.len(), TOKEN_PREFIX.len() + TOKEN_RANDOM_BYTES * 2);
        assert!(
            first[TOKEN_PREFIX.len()..]
                .chars()
                .all(|c| c.is_ascii_hexdigit())
        );
        assert_ne!(first, second);
    }

    #[test]
    fn rate_limiter_allows_up_to_limit_then_denies() {
        let limiter = RateLimiter::with_window(Duration::from_secs(60));

        let first = limiter.check(1, 2);
        assert!(first.allowed);
        assert_eq!(first.remaining, 1);

        let second = limiter.check(1, 2);
        assert!(second.allowed);
        assert_eq!(second.remaining, 0);

        let third = limiter.check(1, 2);
        assert!(!third.allowed);
        assert_eq!(third.remaining, 0);
        assert_eq!(third.limit, 2);
        assert!((1..=60).contains(&third.retry_after_secs));
    }

    #[test]
    fn rate_limiter_tracks_tokens_independently() {
        let limiter = RateLimiter::with_window(Duration::from_secs(60));

        assert!(limiter.check(1, 1).allowed);
        assert!(!limiter.check(1, 1).allowed);
        assert!(limiter.check(2, 1).allowed);
    }

    #[test]
    fn rate_limiter_resets_after_window() {
        let limiter = RateLimiter::with_window(Duration::from_millis(50));

        assert!(limiter.check(1, 1).allowed);
        assert!(!limiter.check(1, 1).allowed);

        std::thread::sleep(Duration::from_millis(80));

        assert!(limiter.check(1, 1).allowed);
    }

    #[test]
    fn rate_limiter_zero_limit_denies_everything() {
        let limiter = RateLimiter::with_window(Duration::from_secs(60));

        let decision = limiter.check(1, 0);
        assert!(!decision.allowed);
        assert_eq!(decision.remaining, 0);
        assert!(decision.retry_after_secs >= 1);
    }
}

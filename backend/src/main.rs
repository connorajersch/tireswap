use clap::Parser;
use std::sync::Arc;

use backend::aggregator::{Aggregator, UpdateOptions};
use backend::analyzer::Analyzer;
use backend::api::{AppState, create_router};
use backend::auth::{DEFAULT_RATE_LIMIT_PER_MINUTE, RateLimiter, generate_token, hash_token};
use backend::db::{ClientToken, Database};
use backend::precompute;
use std::path::Path;

/// Tire Swap Weather Station Finder
#[derive(Parser, Debug)]
#[command(name = "backend")]
#[command(about = "Find nearest weather stations and climate data for tire swap recommendations", long_about = None)]
struct Args {
    /// Update the database with latest weather station and climate data.
    /// By default only data that is new since the last run is downloaded.
    #[arg(long)]
    update_db: bool,

    /// With --update-db, re-download every year in the analysis window instead of
    /// fetching only data that is new since the last run
    #[arg(long)]
    full_refresh: bool,

    /// Latitude of the location to analyze
    #[arg(long)]
    latitude: Option<f64>,

    /// Longitude of the location to analyze
    #[arg(long)]
    longitude: Option<f64>,

    /// Number of nearest stations to consider for analysis
    #[arg(long, short = 'n', default_value = "5")]
    num_stations: usize,

    /// Run as API server
    #[arg(long)]
    serve: bool,

    /// Generate the static GitHub Pages data bundle (index + precomputed results) into this directory
    #[arg(long, value_name = "DIR", conflicts_with_all = ["serve", "update_db", "create_token", "list_tokens", "revoke_token"])]
    precompute: Option<String>,

    /// Locations CSV used by --precompute
    #[arg(long, value_name = "PATH", default_value = "backend/data/locations.csv")]
    locations: String,

    /// Map tiles CSV used by --precompute
    #[arg(long, value_name = "PATH", default_value = "backend/data/map_tiles.csv")]
    map_tiles: String,

    /// Port to run the API server on
    #[arg(long, default_value = "3000")]
    port: u16,

    /// Database file path
    #[arg(long, default_value = "tireswap.db")]
    db_path: String,

    /// Create a public client token with this name and print it once
    #[arg(long, value_name = "NAME", conflicts_with_all = ["list_tokens", "revoke_token"])]
    create_token: Option<String>,

    /// Requests per minute allowed for a token created with --create-token
    #[arg(long, value_name = "N", default_value_t = DEFAULT_RATE_LIMIT_PER_MINUTE)]
    token_rate_limit: u32,

    /// List public client tokens (names, limits, and status; never token values)
    #[arg(long, conflicts_with_all = ["create_token", "revoke_token"])]
    list_tokens: bool,

    /// Revoke a public client token by name
    #[arg(long, value_name = "NAME", conflicts_with_all = ["create_token", "list_tokens"])]
    revoke_token: Option<String>,
}

#[tokio::main]
async fn main() {
    let _ = dotenvy::dotenv();
    let args = Args::parse();

    // Initialize database
    let db = Database::new(&args.db_path).unwrap();
    db.initialize_schema().unwrap();

    // Token management commands operate on the database and exit.
    if let Some(name) = &args.create_token {
        if let Err(e) = create_token(&db, name, args.token_rate_limit) {
            eprintln!("Error creating token: {}", e);
            std::process::exit(1);
        }
        return;
    }
    if args.list_tokens {
        if let Err(e) = list_tokens(&db) {
            eprintln!("Error listing tokens: {}", e);
            std::process::exit(1);
        }
        return;
    }
    if let Some(name) = &args.revoke_token {
        let name = name.trim();
        match db.revoke_client_token(name) {
            Ok(1) => println!("Revoked token '{}'.", name),
            Ok(_) => {
                eprintln!("Error: no active token named '{}'.", name);
                std::process::exit(1);
            }
            Err(e) => {
                eprintln!("Error revoking token: {}", e);
                std::process::exit(1);
            }
        }
        return;
    }

    // Static site data generation (no server involved)
    if let Some(out_dir) = &args.precompute {
        match precompute::run(
            &db,
            Path::new(&args.locations),
            Path::new(out_dir),
            args.num_stations,
        ) {
            Ok(stats) => {
                println!(
                    "Precomputed {} locations ({} with no station data) into {}",
                    stats.written, stats.without_station_data, out_dir
                );
            }
            Err(e) => {
                eprintln!("Error generating static data: {}", e);
                std::process::exit(1);
            }
        }
        match precompute::run_map(
            &db,
            Path::new(&args.map_tiles),
            Path::new(out_dir),
            args.num_stations,
        ) {
            Ok(tiles) => println!("Precomputed {} map tiles into {}", tiles, out_dir),
            Err(e) => {
                eprintln!("Error generating map data: {}", e);
                std::process::exit(1);
            }
        }
        return;
    }

    // If serve mode is enabled, start the API server
    if args.serve {
        run_server(db, args.port).await;
        return;
    }

    // Fetch and store stations and climate data if --update-db is passed
    if args.update_db {
        let aggregator = Aggregator::new(&db);
        let options = UpdateOptions {
            full_refresh: args.full_refresh,
            ..UpdateOptions::default()
        };

        println!("\nFetching stations from API...");
        if let Err(e) = aggregator.update(&options).await {
            eprintln!("Error updating database: {}", e);
        }
    }

    // Analyze tire swap dates for a location (if coordinates provided)
    if let (Some(latitude), Some(longitude)) = (args.latitude, args.longitude) {
        println!("\n--- Tire Swap Analysis ---");
        match Analyzer::new(&db) {
            Ok(analyzer) => {
                println!(
                    "Analyzing tire swap dates for location ({}, {})...\n",
                    latitude, longitude
                );

                match analyzer.analyze(latitude, longitude, args.num_stations) {
                    Ok(recommendation) => {
                        println!(
                            "Based on {} nearest weather stations:",
                            recommendation.stations_analyzed
                        );
                        println!();

                        if let Some(summer) = recommendation.switch_to_summer {
                            println!("🌞 Switch to summer tires: {}", summer);
                        } else {
                            println!("🌞 Switch to summer tires: No data available");
                        }

                        if let Some(winter) = recommendation.switch_to_winter {
                            println!("❄️  Switch to winter tires: {}", winter);
                        } else {
                            println!("❄️  Switch to winter tires: No data available");
                        }
                        println!();
                    }
                    Err(e) => eprintln!("Error analyzing tire swap dates: {}", e),
                }
            }
            Err(e) => eprintln!("Error creating tire swap analyzer: {}", e),
        }
    } else if !args.update_db {
        eprintln!("\nError: Please provide --latitude and --longitude to analyze a location.");
        eprintln!("Or use --update-db to update the database.");
        eprintln!("Or use --serve to start the API server.\n");
        eprintln!("For help, run: cargo run -- --help");
    }
}

/// Run the API server
async fn run_server(db: Database, port: u16) {
    let db_arc = Arc::new(db);
    let user_agent = std::env::var("TIRESWAP_NOMINATIM_UA")
        .unwrap_or_else(|_| "TireSwap/0.1 (tireswap backend)".to_string());
    let geocode_client = reqwest::Client::builder()
        .user_agent(user_agent)
        .build()
        .expect("Failed to build geocoding client");
    let geocode_api_key = std::env::var("GOOGLE_MAPS_API_KEY")
        .or_else(|_| std::env::var("TIRESWAP_GOOGLE_MAPS_API_KEY"))
        .or_else(|_| std::env::var("GMAPS_API_KEY"))
        .ok();
    let using_google = geocode_api_key.is_some();

    let state = AppState {
        db: db_arc,
        geocode_client,
        geocode_cache: Arc::new(std::sync::Mutex::new(std::collections::HashMap::new())),
        google_base_url: "https://maps.googleapis.com".to_string(),
        nominatim_base_url: "https://nominatim.openstreetmap.org".to_string(),
        geocode_api_key,
        rate_limiter: Arc::new(RateLimiter::new()),
    };
    let app = create_router(state);

    let addr = format!("0.0.0.0:{}", port);
    let listener = tokio::net::TcpListener::bind(&addr)
        .await
        .expect("Failed to bind to address");

    println!("🚀 Tire Swap API server running on http://{}", addr);
    println!("   Health check: http://{}/health", addr);
    println!(
        "   Optimal dates: http://{}/api/optimal-dates?latitude=<lat>&longitude=<lon>",
        addr
    );
    if using_google {
        println!("   Geocoding: Google Maps");
    } else {
        println!("   Geocoding: OpenStreetMap Nominatim (no Google Maps API key set)");
    }
    println!(
        "   Auth: Bearer token required on /api/* (manage with --create-token/--list-tokens/--revoke-token)"
    );
    println!();

    axum::serve(listener, app)
        .await
        .expect("Server failed to start");
}

/// Create a client token, print the plaintext once, and store only its hash.
fn create_token(db: &Database, name: &str, rate_limit_per_minute: u32) -> Result<(), String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("token name must not be empty".to_string());
    }
    if rate_limit_per_minute == 0 {
        return Err("rate limit must be at least 1 request per minute".to_string());
    }

    let token = generate_token()?;
    db.create_client_token(name, &hash_token(&token), rate_limit_per_minute as i64)
        .map_err(|e| {
            let message = e.to_string();
            if message.contains("UNIQUE") && message.contains("client_tokens.name") {
                format!("a token named '{}' already exists", name)
            } else if message.contains("UNIQUE") {
                "generated token collided with an existing token; retry".to_string()
            } else {
                message
            }
        })?;

    println!(
        "Created token '{}' ({} requests/minute).",
        name, rate_limit_per_minute
    );
    println!();
    println!("  {}", token);
    println!();
    println!("Store this value now: only its hash is kept, so it cannot be shown again.");
    Ok(())
}

fn list_tokens(db: &Database) -> Result<(), String> {
    let tokens: Vec<ClientToken> = db.list_client_tokens().map_err(|e| e.to_string())?;
    if tokens.is_empty() {
        println!("No client tokens. Create one with: backend --create-token <name>");
        return Ok(());
    }

    println!(
        "{:<4} {:<24} {:>14}  {:<20}  STATUS",
        "ID", "NAME", "REQUESTS/MIN", "CREATED (UTC)"
    );
    for token in tokens {
        let status = match &token.revoked_at {
            Some(revoked_at) => format!("revoked {}", revoked_at),
            None => "active".to_string(),
        };
        println!(
            "{:<4} {:<24} {:>14}  {:<20}  {}",
            token.id, token.name, token.rate_limit_per_minute, token.created_at, status
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_db() -> Database {
        let db = Database::new_in_memory().unwrap();
        db.initialize_schema().unwrap();
        db
    }

    #[test]
    fn create_token_trims_name_and_persists_limit() {
        let db = test_db();
        create_token(&db, "  web  ", 5).unwrap();

        let tokens = db.list_client_tokens().unwrap();
        assert_eq!(tokens.len(), 1);
        assert_eq!(tokens[0].name, "web");
        assert_eq!(tokens[0].rate_limit_per_minute, 5);
        assert_eq!(tokens[0].revoked_at, None);
    }

    #[test]
    fn create_token_rejects_empty_name_and_zero_limit() {
        let db = test_db();
        assert!(create_token(&db, "   ", 60).is_err());
        assert!(create_token(&db, "web", 0).is_err());
        assert!(db.list_client_tokens().unwrap().is_empty());
    }

    #[test]
    fn create_token_duplicate_name_returns_friendly_error() {
        let db = test_db();
        create_token(&db, "web", 60).unwrap();
        let err = create_token(&db, " web ", 60).unwrap_err();
        assert!(
            err.contains("a token named 'web' already exists"),
            "unexpected error: {err}"
        );
    }

    #[test]
    fn list_tokens_handles_empty_and_populated_databases() {
        let db = test_db();
        list_tokens(&db).unwrap();
        create_token(&db, "web", 60).unwrap();
        list_tokens(&db).unwrap();
    }
}

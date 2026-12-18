use clap::Parser;
use std::sync::Arc;

use backend::aggregator::{Aggregator, UpdateOptions};
use backend::analyzer::Analyzer;
use backend::api::{AppState, create_router};
use backend::db::Database;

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

    /// Port to run the API server on
    #[arg(long, default_value = "3000")]
    port: u16,

    /// Database file path
    #[arg(long, default_value = "tireswap.db")]
    db_path: String,
}

#[tokio::main]
async fn main() {
    let _ = dotenvy::dotenv();
    let args = Args::parse();

    // Initialize database
    let db = Database::new(&args.db_path).unwrap();
    db.initialize_schema().unwrap();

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
    println!();

    axum::serve(listener, app)
        .await
        .expect("Server failed to start");
}

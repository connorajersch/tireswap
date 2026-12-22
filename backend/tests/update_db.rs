use axum::extract::Query;
use axum::http::StatusCode;
use axum::routing::get;
use backend::aggregator::{Aggregator, RetryPolicy, UpdateOptions};
use backend::db::Database;
use chrono::{Datelike, Duration, NaiveDate};
use httpmock::{Mock, MockServer};
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration as StdDuration;

fn d(y: i32, m: u32, day: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(y, m, day).unwrap()
}

/// The real number of tries, without the waits.
fn no_waits() -> RetryPolicy {
    RetryPolicy {
        timeout: StdDuration::from_secs(2),
        station_list_waits: vec![StdDuration::ZERO; 4],
        year_waits: vec![StdDuration::ZERO; 2],
    }
}

/// Encode coordinates the way the ECCC climate-stations GeoJSON does:
/// packed `DDMMSSsss` integers (degrees, minutes, seconds with thousandths).
fn encode_dms(deg: f64) -> i64 {
    let sign = if deg < 0.0 { -1 } else { 1 };
    let abs = deg.abs();
    let degrees = abs.trunc();
    let rem_min = (abs - degrees) * 60.0;
    let minutes = rem_min.trunc();
    let seconds = (rem_min - minutes) * 60.0;
    sign * ((degrees * 10_000_000.0) + (minutes * 100_000.0) + (seconds * 1_000.0)).round() as i64
}

fn station_feature(id: i64, name: &str, first: &str, last: &str, lon: f64, lat: f64) -> String {
    serde_json::json!({
        "type": "Feature",
        "properties": {
            "STN_ID": id,
            "STATION_NAME": name,
            "LONGITUDE": encode_dms(lon),
            "LATITUDE": encode_dms(lat),
            "DLY_FIRST_DATE": first,
            "DLY_LAST_DATE": last,
            "ELEVATION": "173.40",
        }
    })
    .to_string()
}

fn stations_body(features: &[String]) -> String {
    format!(
        r#"{{"type":"FeatureCollection","features":[{}]}}"#,
        features.join(",")
    )
}

fn mock_stations<'a>(server: &'a MockServer, features: &[String]) -> Mock<'a> {
    let body = stations_body(features);
    server.mock(|when, then| {
        when.method("GET").path("/stations");
        then.status(200)
            .header("content-type", "application/json")
            .body(body);
    })
}

fn mock_year<'a>(server: &'a MockServer, station_id: i64, year: i64, csv: String) -> Mock<'a> {
    let station_id = station_id.to_string();
    let year = year.to_string();
    server.mock(|when, then| {
        when.method("GET")
            .path("/data")
            .query_param("format", "csv")
            .query_param("stationID", station_id)
            .query_param("Year", year)
            .query_param("Month", "1")
            .query_param("Day", "1")
            .query_param("timeframe", "2");
        then.status(200)
            .header("content-type", "text/csv")
            .body(csv);
    })
}

/// Daily CSV for one station-year with a simple climate: cold before April 11 and from
/// November 5 onwards, warm in between. With the trailing 7-day window every year yields
/// switch_to_summer = April 13 and switch_to_winter = November 9.
fn year_csv(year: i32, reported_until: Option<NaiveDate>) -> String {
    let mut out = String::from(
        "\u{feff}\"Longitude (x)\",\"Latitude (y)\",\"Station Name\",\"Climate ID\",\"Date/Time\",\"Year\",\"Month\",\"Day\",\"Data Quality\",\"Max Temp (°C)\",\"Max Temp Flag\",\"Min Temp (°C)\",\"Min Temp Flag\",\"Mean Temp (°C)\",\"Mean Temp Flag\"\r\n",
    );
    let mut date = d(year, 1, 1);
    while date.year() == year {
        let temp = match reported_until {
            Some(limit) if date > limit => String::new(),
            _ => {
                let warm =
                    (date.month(), date.day()) >= (4, 11) && (date.month(), date.day()) <= (11, 4);
                if warm {
                    "15.0".to_string()
                } else {
                    "2.0".to_string()
                }
            }
        };
        out.push_str(&format!(
            "\"-80.0\",\"43.0\",\"TEST\",\"123\",\"{}\",\"{}\",\"{:02}\",\"{:02}\",\"\",\"{}\",\"\",\"{}\",\"\",\"{}\",\"\"\r\n",
            date.format("%Y-%m-%d"),
            year,
            date.month(),
            date.day(),
            temp,
            temp,
            temp
        ));
        date += Duration::days(1);
    }
    out
}

fn register_window_mocks<'a>(
    server: &'a MockServer,
    station_ids: &[i64],
    years: std::ops::RangeInclusive<i32>,
    current_year: i32,
    reported_until: NaiveDate,
) -> HashMap<(i64, i64), Mock<'a>> {
    let mut mocks = HashMap::new();
    for &id in station_ids {
        for year in years.clone() {
            let until = if year == current_year {
                Some(reported_until)
            } else {
                None
            };
            let mock = mock_year(server, id, year as i64, year_csv(year, until));
            mocks.insert((id, year as i64), mock);
        }
    }
    mocks
}

#[tokio::test]
async fn incremental_update_only_downloads_new_data() {
    let db = Database::new_in_memory().unwrap();
    db.initialize_schema().unwrap();
    let server = MockServer::start();
    let stations_url = format!("{}/stations", server.base_url());
    let data_url = format!("{}/data", server.base_url());

    let station_a =
        |last: &str| station_feature(1001, "STATION A", "2015-01-01 00:00:00", last, -80.0, 43.0);
    let station_b =
        |last: &str| station_feature(1002, "STATION B", "2015-01-01 00:00:00", last, -80.5, 43.5);
    let inactive = station_feature(
        1003,
        "INACTIVE",
        "2015-01-01 00:00:00",
        "2026-11-01 00:00:00",
        -80.0,
        43.0,
    );
    let insufficient = station_feature(
        1004,
        "NEWISH",
        "2024-01-01 00:00:00",
        "2026-12-15 00:00:00",
        -80.0,
        43.0,
    );

    let mut stations_mock = mock_stations(
        &server,
        &[
            station_a("2026-12-15 00:00:00"),
            station_b("2026-12-10 00:00:00"),
            inactive,
            insufficient,
        ],
    );
    let data_mocks =
        register_window_mocks(&server, &[1001, 1002], 2021..=2026, 2026, d(2026, 12, 15));

    let options = UpdateOptions {
        full_refresh: false,
        concurrency: 4,
        today: d(2026, 12, 17),
    };
    let aggregator = Aggregator::with_urls(&db, &stations_url, &data_url);

    // Run 1: empty database -> the six-year window for both active stations.
    let stats = aggregator.update(&options).await.unwrap();
    assert_eq!(stats.stations_total, 4);
    assert_eq!(stats.stations_inserted, 2);
    assert_eq!(stats.stations_inactive, 1);
    assert_eq!(stats.stations_insufficient, 1);
    assert_eq!(stats.stations_refreshed, 2);
    assert_eq!(stats.stations_skipped, 0);
    assert_eq!(stats.years_fetched, 12);
    assert_eq!(stats.years_failed, 0);
    assert_eq!(stats.aggregates_updated, 2);
    assert_eq!(stations_mock.hits(), 1);
    for (&(id, year), mock) in &data_mocks {
        assert_eq!(
            mock.hits(),
            1,
            "expected one fetch of station {} year {}",
            id,
            year
        );
    }
    assert!(db.get_data_by_station(1003).unwrap().is_empty());
    assert!(db.get_data_by_station(1004).unwrap().is_empty());

    // Station coordinates come back as decimal degrees, not raw packed DMS.
    let stations = db.get_all_stations().unwrap();
    assert!(stations.iter().all(|s| s.elevation_m == Some(173.4)));
    let (_, _, lon_a, lat_a) = db.get_station_by_id(1001).unwrap().unwrap();
    assert!((lon_a - -80.0).abs() < 1e-9, "lon_a = {lon_a}");
    assert!((lat_a - 43.0).abs() < 1e-9, "lat_a = {lat_a}");
    let (_, _, lon_b, lat_b) = db.get_station_by_id(1002).unwrap().unwrap();
    assert!((lon_b - -80.5).abs() < 1e-9, "lon_b = {lon_b}");
    assert!((lat_b - 43.5).abs() < 1e-9, "lat_b = {lat_b}");

    // Aggregate over 2021..=2026: the 7-day mean crosses 7°C on Apr 13 and Nov 9.
    let data_a = db.get_data_by_station(1001).unwrap();
    assert_eq!(data_a.len(), 1);
    assert_eq!(data_a[0].year, 2026);
    assert_eq!(data_a[0].switch_to_summer.as_deref(), Some("2023-04-13"));
    assert_eq!(data_a[0].switch_to_winter.as_deref(), Some("2023-11-09"));

    // Run 2: nothing changed -> no climate data requested at all.
    let stats = aggregator.update(&options).await.unwrap();
    assert_eq!(stats.stations_inserted, 2);
    assert_eq!(stats.stations_refreshed, 0);
    assert_eq!(stats.stations_skipped, 2);
    assert_eq!(stats.years_fetched, 0);
    assert_eq!(stats.aggregates_updated, 2);
    assert_eq!(stations_mock.hits(), 2);
    for (&(id, year), mock) in &data_mocks {
        assert_eq!(
            mock.hits(),
            1,
            "up-to-date station {} year {} was refetched",
            id,
            year
        );
    }

    // Run 3: station A reports a new day -> only A's current year is downloaded.
    stations_mock.delete();
    let mut stations_mock = mock_stations(
        &server,
        &[
            station_a("2026-12-16 00:00:00"),
            station_b("2026-12-10 00:00:00"),
        ],
    );
    let stats = aggregator.update(&options).await.unwrap();
    assert_eq!(stats.stations_refreshed, 1);
    assert_eq!(stats.stations_skipped, 1);
    assert_eq!(stats.years_fetched, 1);
    assert_eq!(stations_mock.hits(), 1);
    assert_eq!(data_mocks[&(1001, 2026)].hits(), 2);
    for (&(id, year), mock) in &data_mocks {
        if (id, year) != (1001, 2026) {
            assert_eq!(
                mock.hits(),
                1,
                "unexpected refetch of station {} year {}",
                id,
                year
            );
        }
    }

    // Run 4: full refresh re-downloads the whole window for both stations.
    let stats = aggregator
        .update(&UpdateOptions {
            full_refresh: true,
            ..options.clone()
        })
        .await
        .unwrap();
    assert_eq!(stats.stations_refreshed, 2);
    assert_eq!(stats.years_fetched, 12);
    assert_eq!(data_mocks[&(1001, 2026)].hits(), 3);
    assert_eq!(data_mocks[&(1001, 2021)].hits(), 2);
    assert_eq!(data_mocks[&(1002, 2026)].hits(), 2);

    // Run 5: roll over into 2027. Both stations updated, so the new year is downloaded
    // and 2026 is finalized once (its last fetch was before the year ended).
    stations_mock.delete();
    let mut stations_mock = mock_stations(
        &server,
        &[
            station_a("2027-01-04 00:00:00"),
            station_b("2027-01-04 00:00:00"),
        ],
    );
    let y27_a = mock_year(&server, 1001, 2027, year_csv(2027, Some(d(2027, 1, 4))));
    let y27_b = mock_year(&server, 1002, 2027, year_csv(2027, Some(d(2027, 1, 4))));
    let options_2027 = UpdateOptions {
        full_refresh: false,
        concurrency: 4,
        today: d(2027, 1, 5),
    };

    let stats = aggregator.update(&options_2027).await.unwrap();
    assert_eq!(stats.stations_refreshed, 2);
    assert_eq!(stats.years_fetched, 4);
    assert_eq!(y27_a.hits(), 1);
    assert_eq!(y27_b.hits(), 1);
    assert_eq!(data_mocks[&(1001, 2026)].hits(), 4);
    assert_eq!(data_mocks[&(1002, 2026)].hits(), 3);
    assert_eq!(data_mocks[&(1001, 2025)].hits(), 2);

    // A partial 2027 contributes no dates yet; the aggregate still comes from 2022..2026.
    let data_2027 = db.get_data_by_station(1001).unwrap();
    assert_eq!(data_2027[0].year, 2027);
    assert_eq!(data_2027[0].switch_to_summer.as_deref(), Some("2023-04-13"));
    assert_eq!(data_2027[0].switch_to_winter.as_deref(), Some("2023-11-09"));

    // Run 6, later in 2027 with nothing new: 2026 is already finalized, so no requests.
    stations_mock.delete();
    let stations_mock = mock_stations(
        &server,
        &[
            station_a("2027-01-04 00:00:00"),
            station_b("2027-01-04 00:00:00"),
        ],
    );
    let stats = aggregator.update(&options_2027).await.unwrap();
    assert_eq!(stats.stations_refreshed, 0);
    assert_eq!(stats.stations_skipped, 2);
    assert_eq!(stats.years_fetched, 0);
    assert_eq!(stations_mock.hits(), 1);
    assert_eq!(data_mocks[&(1001, 2026)].hits(), 4);
    assert_eq!(y27_a.hits(), 1);
}

#[tokio::test]
async fn failed_year_is_retried_on_next_update() {
    let db = Database::new_in_memory().unwrap();
    db.initialize_schema().unwrap();
    let server = MockServer::start();
    let stations_url = format!("{}/stations", server.base_url());
    let data_url = format!("{}/data", server.base_url());

    let station = station_feature(
        2001,
        "STATION",
        "2015-01-01 00:00:00",
        "2026-12-15 00:00:00",
        -80.0,
        43.0,
    );
    let _stations_mock = mock_stations(&server, &[station]);

    let data_mocks = register_window_mocks(&server, &[2001], 2021..=2025, 2026, d(2026, 12, 15));
    let mut failing_2026 = server.mock(|when, then| {
        when.method("GET").path("/data").query_param("Year", "2026");
        then.status(500).body("boom");
    });

    let options = UpdateOptions {
        full_refresh: false,
        concurrency: 2,
        today: d(2026, 12, 17),
    };
    let mut aggregator = Aggregator::with_urls(&db, &stations_url, &data_url);
    aggregator.retry = no_waits();

    // The failed year is not recorded: 5 years fetched, 2026 retried next time.
    let stats = aggregator.update(&options).await.unwrap();
    assert_eq!(stats.years_fetched, 5);
    assert_eq!(stats.years_failed, 1);
    let fetched_years: Vec<i64> = db
        .get_year_fetches(2001)
        .unwrap()
        .into_iter()
        .map(|f| f.year)
        .collect();
    assert_eq!(fetched_years, vec![2021, 2022, 2023, 2024, 2025]);

    assert_eq!(failing_2026.calls(), 3);

    // Replace the failing endpoint with a working one; the next run fetches only 2026.
    failing_2026.delete();
    let ok_2026 = mock_year(&server, 2001, 2026, year_csv(2026, Some(d(2026, 12, 15))));
    let stats = aggregator.update(&options).await.unwrap();
    assert_eq!(stats.stations_refreshed, 1);
    assert_eq!(stats.years_fetched, 1);
    assert_eq!(stats.years_failed, 0);
    assert_eq!(ok_2026.hits(), 1);
    for mock in data_mocks.values() {
        assert_eq!(mock.hits(), 1);
    }

    let data = db.get_data_by_station(2001).unwrap();
    assert_eq!(data[0].switch_to_summer.as_deref(), Some("2023-04-13"));
    assert_eq!(data[0].switch_to_winter.as_deref(), Some("2023-11-09"));
}

#[tokio::test]
async fn failed_refresh_of_a_known_year_is_retried_on_next_update() {
    let server = MockServer::start();
    let station =
        |last: &str| station_feature(2002, "STATION", "2015-01-01 00:00:00", last, -80.0, 43.0);
    let mut stations_mock = mock_stations(&server, &[station("2026-12-15 00:00:00")]);
    let mut data_mocks =
        register_window_mocks(&server, &[2002], 2021..=2026, 2026, d(2026, 12, 15));

    let db = Database::new_in_memory().unwrap();
    db.initialize_schema().unwrap();
    let mut aggregator = Aggregator::with_urls(&db, &server.url("/stations"), &server.url("/data"));
    aggregator.retry = no_waits();
    let options = UpdateOptions {
        full_refresh: false,
        concurrency: 1,
        today: d(2026, 12, 17),
    };
    assert_eq!(aggregator.update(&options).await.unwrap().years_fetched, 6);

    // The station reports a new day, but downloading the current year fails.
    stations_mock.delete();
    let _stations_mock = mock_stations(&server, &[station("2026-12-16 00:00:00")]);
    data_mocks.remove(&(2002, 2026)).unwrap().delete();
    assert_eq!(aggregator.update(&options).await.unwrap().years_failed, 1);

    // Nothing new is reported, yet the failed year is requested again.
    let _ok = mock_year(&server, 2002, 2026, year_csv(2026, Some(d(2026, 12, 16))));
    assert_eq!(aggregator.update(&options).await.unwrap().years_fetched, 1);
}

#[tokio::test]
async fn redirect_for_missing_year_is_recorded_and_not_retried() {
    let db = Database::new_in_memory().unwrap();
    db.initialize_schema().unwrap();
    let server = MockServer::start();
    let stations_url = format!("{}/stations", server.base_url());
    let data_url = format!("{}/data", server.base_url());

    // Station history starts in 2022, so the window's first year (2021) has no data.
    let station =
        |last: &str| station_feature(3001, "STATION", "2021-06-01 00:00:00", last, -80.0, 43.0);
    let mut stations_mock = mock_stations(&server, &[station("2026-12-15 00:00:00")]);

    let redirect_2021 = server.mock(|when, then| {
        when.method("GET").path("/data").query_param("Year", "2021");
        then.status(302).header(
            "location",
            "https://climate.weather.gc.ca/historical_data/search_historic_data_e.html",
        );
    });
    let _data_mocks = register_window_mocks(&server, &[3001], 2022..=2026, 2026, d(2026, 12, 15));

    let options = UpdateOptions {
        full_refresh: false,
        concurrency: 2,
        today: d(2026, 12, 17),
    };
    let aggregator = Aggregator::with_urls(&db, &stations_url, &data_url);

    let stats = aggregator.update(&options).await.unwrap();
    assert_eq!(stats.years_fetched, 5);
    assert_eq!(stats.years_without_data, 1);
    assert_eq!(stats.years_failed, 0);
    assert_eq!(redirect_2021.hits(), 1);

    let data = db.get_data_by_station(3001).unwrap();
    assert_eq!(data[0].switch_to_summer.as_deref(), Some("2023-04-13"));
    assert_eq!(data[0].switch_to_winter.as_deref(), Some("2023-11-09"));

    // The station reports a new day: only the current year is requested, 2021 is not retried.
    stations_mock.delete();
    let _stations_mock = mock_stations(&server, &[station("2026-12-16 00:00:00")]);
    let stats = aggregator.update(&options).await.unwrap();
    assert_eq!(stats.stations_refreshed, 1);
    assert_eq!(stats.years_fetched, 1);
    assert_eq!(stats.years_without_data, 0);
    assert_eq!(redirect_2021.hits(), 1);
}

#[tokio::test]
async fn temporary_errors_are_retried_until_they_clear() {
    let station = station_feature(
        4001,
        "STATION",
        "2015-01-01 00:00:00",
        "2026-12-15 00:00:00",
        -80.0,
        43.0,
    );
    let list = stations_body(&[station]);
    let list_tries = Arc::new(AtomicUsize::new(0));
    let year_tries = Arc::new(AtomicUsize::new(0));

    // The station list fails, then hangs, then works. The first year download fails.
    let (list_count, year_count) = (list_tries.clone(), year_tries.clone());
    let app = axum::Router::new()
        .route(
            "/stations",
            get(move || async move {
                match list_count.fetch_add(1, Ordering::SeqCst) {
                    0 => (StatusCode::SERVICE_UNAVAILABLE, String::new()),
                    1 => {
                        tokio::time::sleep(StdDuration::from_secs(60)).await;
                        (StatusCode::OK, String::new())
                    }
                    _ => (StatusCode::OK, list),
                }
            }),
        )
        .route(
            "/data",
            get(
                move |Query(query): Query<HashMap<String, String>>| async move {
                    if year_count.fetch_add(1, Ordering::SeqCst) == 0 {
                        return (StatusCode::INTERNAL_SERVER_ERROR, String::new());
                    }
                    let year: i32 = query["Year"].parse().unwrap();
                    let until = (year == 2026).then(|| d(2026, 12, 15));
                    (StatusCode::OK, year_csv(year, until))
                },
            ),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let db = Database::new_in_memory().unwrap();
    db.initialize_schema().unwrap();
    let mut aggregator =
        Aggregator::with_urls(&db, &format!("{base}/stations"), &format!("{base}/data"));
    aggregator.retry = no_waits();
    let stats = aggregator
        .update(&UpdateOptions {
            today: d(2026, 12, 17),
            ..UpdateOptions::default()
        })
        .await
        .unwrap();

    assert_eq!(list_tries.load(Ordering::SeqCst), 3);
    assert_eq!(year_tries.load(Ordering::SeqCst), 7);
    assert_eq!((stats.years_fetched, stats.years_failed), (6, 0));
}

#[tokio::test]
async fn station_list_gives_up_after_five_tries() {
    let server = MockServer::start();
    let stations = server.mock(|when, then| {
        when.method("GET").path("/stations");
        then.status(503);
    });
    let db = Database::new_in_memory().unwrap();
    db.initialize_schema().unwrap();
    let mut aggregator = Aggregator::with_urls(&db, &server.url("/stations"), &server.url("/data"));
    aggregator.retry = no_waits();

    let error = aggregator
        .update(&UpdateOptions::default())
        .await
        .unwrap_err()
        .to_string();
    assert_eq!(stations.calls(), 5);
    assert_eq!(
        error,
        "server returned 503 Service Unavailable (tried 5 times)"
    );
}

#[tokio::test]
async fn connection_errors_name_the_cause() {
    // Take a free port, then close it so that nothing is listening.
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/", listener.local_addr().unwrap());
    drop(listener);

    let db = Database::new_in_memory().unwrap();
    db.initialize_schema().unwrap();
    let mut aggregator = Aggregator::with_urls(&db, &url, &url);
    aggregator.retry = no_waits();
    let error = aggregator
        .update(&UpdateOptions::default())
        .await
        .unwrap_err()
        .to_string();
    assert!(error.contains("Connection refused"), "{error}");
}

#[tokio::test]
async fn update_fails_when_too_many_downloads_fail() {
    let server = MockServer::start();
    let station = |id| {
        station_feature(
            id,
            "STATION",
            "2015-01-01 00:00:00",
            "2026-12-15 00:00:00",
            -80.0,
            43.0,
        )
    };
    let _stations = mock_stations(&server, &[station(5001), station(5002), station(5003)]);
    let down = server.mock(|when, then| {
        when.method("GET").path("/data");
        then.status(500);
    });

    let db = Database::new_in_memory().unwrap();
    db.initialize_schema().unwrap();
    let mut aggregator = Aggregator::with_urls(&db, &server.url("/stations"), &server.url("/data"));
    aggregator.retry = no_waits();
    let error = aggregator
        .update(&UpdateOptions {
            full_refresh: false,
            concurrency: 1,
            today: d(2026, 12, 17),
        })
        .await
        .unwrap_err()
        .to_string();

    // It stops after the first station instead of working through all three.
    assert_eq!(
        error,
        "too many climate downloads failed: 6 of 18 (limit 5)"
    );
    assert_eq!(down.calls(), 18);
    assert!(db.get_data_by_station(5001).unwrap().is_empty());
}

#[test]
fn update_failure_exits_nonzero() {
    let server = MockServer::start();
    let _stations = server.mock(|when, then| {
        when.method("GET").path("/stations");
        // Not a temporary error, so the binary does not wait and try again.
        then.status(404).body("not found");
    });

    let dir = std::env::temp_dir().join(format!("tireswap-update-fail-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let db_path = dir.join("tireswap.db");

    let output = std::process::Command::new(env!("CARGO_BIN_EXE_backend"))
        .arg("--update-db")
        .arg("--db-path")
        .arg(&db_path)
        .env(
            "TIRESWAP_STATIONS_URL",
            format!("{}/stations", server.base_url()),
        )
        .env(
            "TIRESWAP_CLIMATE_DATA_URL",
            format!("{}/data", server.base_url()),
        )
        .output()
        .expect("failed to run backend binary");

    assert_eq!(
        output.status.code(),
        Some(1),
        "expected exit code 1, stderr: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        stderr.contains("Error updating database: station list request returned 404"),
        "stderr: {stderr}"
    );

    std::fs::remove_dir_all(&dir).unwrap();
}

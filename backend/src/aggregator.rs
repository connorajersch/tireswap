use crate::db::{Database, YearlyData};
use crate::stats::{SEASON_SUMMER, SEASON_WINTER, YearlyDate, stored_outliers, summarize_season};
use chrono::{Datelike, Duration, NaiveDate, NaiveDateTime, Utc};
use indicatif::{ProgressBar, ProgressStyle};
use reqwest::{Client, RequestBuilder, StatusCode};
use std::collections::{BTreeMap, HashMap};
use std::time::Duration as StdDuration;

pub const STATIONS_URL: &str =
    "https://api.weather.gc.ca/collections/climate-stations/items?limit=99999";
pub const CLIMATE_DATA_URL: &str = "https://climate.weather.gc.ca/climate_data/bulk_data_e.html";

/// Decode an ECCC station coordinate from the climate-stations GeoJSON.
///
/// The API returns integers packed as `DDMMSSsss`: degrees * 10_000_000 +
/// minutes * 100_000 + seconds * 1_000 (seconds may have a fractional part).
/// For example `421632000` is 42°16'32" = 42.27556°, not 42.1632°. The sign
/// carries the hemisphere. Verified against the decimal `Latitude (y)` /
/// `Longitude (x)` columns in the daily bulk CSV headers.
fn decode_station_coordinate(value: i64) -> f64 {
    let sign = if value < 0 { -1.0 } else { 1.0 };
    let abs = value.unsigned_abs();
    let degrees = (abs / 10_000_000) as f64;
    let minutes = ((abs / 100_000) % 100) as f64;
    let seconds = (abs % 100_000) as f64 / 1_000.0;
    sign * (degrees + minutes / 60.0 + seconds / 3600.0)
}

/// Analysis window: the current calendar year plus the five prior years.
pub const WINDOW_YEARS: i64 = 6;

/// Longest wait for ECCC to accept a connection.
const CONNECT_TIMEOUT: StdDuration = StdDuration::from_secs(15);

/// An update stops once more than this share of its year downloads have failed.
const MAX_FAILED_PERCENT: usize = 1;

/// Failures always tolerated, so one broken file cannot block a small update.
const MIN_ALLOWED_FAILURES: usize = 5;

/// How hard to try when ECCC does not answer. Each list holds the waits between tries,
/// so a request is made at most once more than its length.
#[derive(Debug, Clone)]
pub struct RetryPolicy {
    /// Limit for one try, including the download.
    pub timeout: StdDuration,
    pub station_list_waits: Vec<StdDuration>,
    pub year_waits: Vec<StdDuration>,
}

impl Default for RetryPolicy {
    fn default() -> Self {
        Self {
            timeout: StdDuration::from_secs(60),
            station_list_waits: [5, 15, 30, 60].map(StdDuration::from_secs).to_vec(),
            year_waits: [5, 15].map(StdDuration::from_secs).to_vec(),
        }
    }
}

/// Configuration for a database refresh run.
#[derive(Debug, Clone)]
pub struct UpdateOptions {
    /// Ignore recorded fetch state and download every year in the window again.
    pub full_refresh: bool,
    /// Maximum number of stations fetched concurrently.
    pub concurrency: usize,
    /// Date used for the "active station" filter, the window and the current year.
    pub today: NaiveDate,
}

impl Default for UpdateOptions {
    fn default() -> Self {
        Self {
            full_refresh: false,
            concurrency: 10,
            today: Utc::now().date_naive(),
        }
    }
}

/// Counters describing what an update run did.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct UpdateStats {
    pub stations_total: usize,
    pub stations_inserted: usize,
    pub stations_inactive: usize,
    pub stations_insufficient: usize,
    pub stations_refreshed: usize,
    pub stations_skipped: usize,
    pub years_fetched: usize,
    pub years_without_data: usize,
    pub years_failed: usize,
    pub aggregates_updated: usize,
}

pub struct Aggregator<'a> {
    pub client: Client,
    pub db: &'a Database,
    pub retry: RetryPolicy,
    stations_url: String,
    climate_data_url: String,
}

/// An active station returned by the latest station sync.
#[derive(Debug, Clone)]
struct ActiveStation {
    id: i64,
    name: String,
    dly_first_date: Option<String>,
    dly_last_date: Option<String>,
    /// `dly_last_date` stored by the previous run, if the station was already known.
    previous_dly_last_date: Option<String>,
}

#[derive(Debug, Default)]
struct StationRefreshOutcome {
    fetched: usize,
    no_data: usize,
    failed: usize,
}

impl<'a> Aggregator<'a> {
    pub fn new(db: &'a Database) -> Self {
        Self::with_urls(db, STATIONS_URL, CLIMATE_DATA_URL)
    }

    /// Build an aggregator pointed at custom endpoints (used by tests).
    pub fn with_urls(db: &'a Database, stations_url: &str, climate_data_url: &str) -> Self {
        let client = Client::builder()
            // The climate data endpoint redirects to an HTML search page for
            // station/years that have no data. Do not follow that; treat it as "no data".
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(CONNECT_TIMEOUT)
            .build()
            .expect("failed to build HTTP client");
        Aggregator {
            client,
            db,
            retry: RetryPolicy::default(),
            stations_url: stations_url.to_string(),
            climate_data_url: climate_data_url.to_string(),
        }
    }

    /// Refresh the database incrementally.
    ///
    /// 1. Sync the station catalogue (one request).
    /// 2. Download only the station-years that are missing or have newer observations:
    ///    - a station whose `DLY_LAST_DATE` did not move is skipped entirely;
    ///    - years already downloaded are not requested again;
    ///    - the current year is re-downloaded when the station has new observations;
    ///    - the previous year is re-downloaded once after January 1st if it was last
    ///      fetched before the year ended, to pick up late-arriving observations.
    /// 3. Recompute the per-station aggregate rows in `data` from the stored per-year
    ///    results (`yearly_data`).
    ///
    /// Fails without recomputing when too many downloads fail, so that a site is not
    /// built from incomplete data.
    pub async fn update(
        &self,
        options: &UpdateOptions,
    ) -> Result<UpdateStats, Box<dyn std::error::Error>> {
        let mut stats = UpdateStats::default();
        let active = self.refresh_stations(options.today, &mut stats).await?;
        let active_ids: Vec<i64> = active.iter().map(|s| s.id).collect();
        let current_year = options.today.year() as i64;

        let mut plan: Vec<(ActiveStation, Vec<i64>)> = Vec::new();
        for station in active {
            let fetched_dates: HashMap<i64, NaiveDate> = self
                .db
                .get_year_fetches(station.id)?
                .into_iter()
                .filter_map(|f| {
                    NaiveDate::parse_from_str(&f.fetched_at, "%Y-%m-%d")
                        .ok()
                        .map(|d| (f.year, d))
                })
                .collect();

            let data_changed = station.previous_dly_last_date != station.dly_last_date;
            let first_year = station
                .dly_first_date
                .as_deref()
                .and_then(Self::year_from_date)
                .unwrap_or(i64::MIN);

            let years = plan_years(
                first_year,
                current_year,
                data_changed,
                &fetched_dates,
                options.full_refresh,
            );

            if years.is_empty() {
                stats.stations_skipped += 1;
            } else {
                plan.push((station, years));
            }
        }

        let total_years: usize = plan.iter().map(|(_, years)| years.len()).sum();
        println!(
            "\nClimate data refresh: {} station(s) need data, {} already up to date ({} year download(s))",
            plan.len(),
            stats.stations_skipped,
            total_years
        );

        if !plan.is_empty() {
            // The station's new last date is already stored, so without this a year that
            // fails now would look up to date in the next run.
            let planned: Vec<(i64, i64)> = plan
                .iter()
                .flat_map(|(station, years)| years.iter().map(|year| (station.id, *year)))
                .collect();
            self.db.clear_year_fetches(&planned)?;

            let allowed = allowed_failures(total_years);
            let pb = ProgressBar::new(plan.len() as u64);
            pb.set_style(
                ProgressStyle::default_bar()
                    .template("[{elapsed_precise}] {bar:40.cyan/blue} {pos}/{len} {msg}")
                    .unwrap()
                    .progress_chars("##-"),
            );
            pb.set_message("Refreshing climate data...");

            use futures::stream::{self, StreamExt};
            let concurrency = options.concurrency.max(1);
            let mut stream = stream::iter(plan)
                .map(|(station, years)| async move {
                    let result = self
                        .refresh_station(station.id, &years, options.today)
                        .await;
                    (result, station.name)
                })
                .buffer_unordered(concurrency);

            while let Some((result, name)) = stream.next().await {
                match result {
                    Ok(outcome) => {
                        stats.stations_refreshed += 1;
                        stats.years_fetched += outcome.fetched;
                        stats.years_without_data += outcome.no_data;
                        stats.years_failed += outcome.failed;
                    }
                    Err(e) => eprintln!("\n  ✗ Error refreshing {}: {}", name, e),
                }
                pb.inc(1);

                // Stop here instead of retrying thousands of files during an outage.
                if stats.years_failed > allowed {
                    pb.abandon_with_message("Climate data refresh stopped");
                    return Err(format!(
                        "too many climate downloads failed: {} of {} (limit {})",
                        stats.years_failed, total_years, allowed
                    )
                    .into());
                }
            }
            pb.finish_with_message("Climate data refresh complete");
        }

        stats.aggregates_updated = self.recompute_aggregates(&active_ids, current_year)?;

        println!(
            "Year downloads: {} fetched, {} without data, {} failed; {} station(s) skipped",
            stats.years_fetched,
            stats.years_without_data,
            stats.years_failed,
            stats.stations_skipped
        );
        println!(
            "Recommendation aggregates updated for {} station(s)",
            stats.aggregates_updated
        );

        Ok(stats)
    }

    /// Fetch the station catalogue and upsert all active stations.
    ///
    /// Only stations that reported data within the last week and have at least five
    /// years of observations are kept. Returns those stations along with the
    /// `DLY_LAST_DATE` they had in the database before this run.
    async fn refresh_stations(
        &self,
        today: NaiveDate,
        stats: &mut UpdateStats,
    ) -> Result<Vec<ActiveStation>, Box<dyn std::error::Error>> {
        let previous: HashMap<i64, String> = self
            .db
            .get_all_stations()?
            .into_iter()
            .filter_map(|s| s.dly_last_date.map(|d| (s.id, d)))
            .collect();

        let (status, body) = self
            .fetch(
                self.client.get(&self.stations_url),
                &self.retry.station_list_waits,
            )
            .await?;
        if !status.is_success() {
            return Err(format!("station list request returned {status}").into());
        }

        let json: serde_json::Value = serde_json::from_str(&body)?;

        let features = json["features"]
            .as_array()
            .ok_or("No features array in response")?;

        let pb = ProgressBar::new(features.len() as u64);
        pb.set_style(
            ProgressStyle::default_bar()
                .template("[{elapsed_precise}] {bar:40.cyan/blue} {pos}/{len} {msg}")
                .unwrap()
                .progress_chars("##-"),
        );
        pb.set_message("Processing stations...");

        let mut active = Vec::new();

        for feature in features {
            let properties = &feature["properties"];

            if let (Some(id), Some(name), Some(lon), Some(lat)) = (
                properties["STN_ID"].as_i64(),
                properties["STATION_NAME"].as_str(),
                properties["LONGITUDE"].as_i64(),
                properties["LATITUDE"].as_i64(),
            ) {
                stats.stations_total += 1;
                let lon_x = decode_station_coordinate(lon);
                let lat_y = decode_station_coordinate(lat);
                let dly_first_date = properties["DLY_FIRST_DATE"].as_str();
                let dly_last_date = properties["DLY_LAST_DATE"].as_str();
                // Sent as text ("1103.00").
                let elevation_m = properties["ELEVATION"]
                    .as_str()
                    .and_then(|value| value.trim().parse().ok());

                // Filter out inactive stations
                if !Self::is_station_active(dly_last_date, today) {
                    stats.stations_inactive += 1;
                    pb.inc(1);
                    continue;
                }

                // Filter out stations with less than 5 years of data
                if !Self::has_sufficient_data(dly_first_date, dly_last_date) {
                    stats.stations_insufficient += 1;
                    pb.inc(1);
                    continue;
                }

                match self.db.insert_station(
                    id,
                    &name.to_string(),
                    lon_x,
                    lat_y,
                    dly_first_date,
                    dly_last_date,
                    elevation_m,
                ) {
                    Ok(_) => {
                        stats.stations_inserted += 1;
                        active.push(ActiveStation {
                            id,
                            name: name.to_string(),
                            dly_first_date: dly_first_date.map(str::to_string),
                            dly_last_date: dly_last_date.map(str::to_string),
                            previous_dly_last_date: previous.get(&id).cloned(),
                        });
                    }
                    Err(e) => eprintln!("Error inserting station ID {}: {}", id, e),
                }
            }
            pb.inc(1);
        }

        pb.finish_with_message("Station processing complete");
        println!("\nTotal stations processed: {}", stats.stations_total);
        println!("Active stations (inserted): {}", stats.stations_inserted);
        println!(
            "Inactive stations (filtered out): {}",
            stats.stations_inactive
        );
        println!(
            "Insufficient data (<5 years): {}",
            stats.stations_insufficient
        );

        Ok(active)
    }

    /// Download the requested years for one station, store the per-year results and
    /// record the successful fetches.
    async fn refresh_station(
        &self,
        station_id: i64,
        years: &[i64],
        today: NaiveDate,
    ) -> Result<StationRefreshOutcome, Box<dyn std::error::Error>> {
        let mut outcome = StationRefreshOutcome::default();
        let fetched_at = today.format("%Y-%m-%d").to_string();

        for &year in years {
            match self.fetch_year_data(station_id, year).await {
                Ok(Some(records)) => {
                    let (summer, winter) = compute_switch_dates(&records);
                    self.db.upsert_yearly_data(
                        station_id,
                        year,
                        summer.map(|d| d.format("%Y-%m-%d").to_string()).as_deref(),
                        winter.map(|d| d.format("%Y-%m-%d").to_string()).as_deref(),
                    )?;
                    self.db.mark_year_fetched(station_id, year, &fetched_at)?;
                    outcome.fetched += 1;
                }
                Ok(None) => {
                    // No observations for this station-year. Keep any values computed
                    // earlier and remember the attempt so older years are not retried.
                    self.db.mark_year_fetched(station_id, year, &fetched_at)?;
                    outcome.no_data += 1;
                }
                Err(e) => {
                    eprintln!("\n  ✗ Station {} year {}: {}", station_id, year, e);
                    outcome.failed += 1;
                }
            }
        }

        Ok(outcome)
    }

    /// Send a GET request, trying again after each wait when the connection fails, the
    /// try times out, or the server answers 429 or 5xx. Any other status is returned.
    async fn fetch(
        &self,
        request: RequestBuilder,
        waits: &[StdDuration],
    ) -> Result<(StatusCode, String), String> {
        let request = request.timeout(self.retry.timeout);
        let mut waits_left = waits.iter();
        loop {
            let this_try = request.try_clone().expect("GET requests have no body");
            let error = match fetch_once(this_try).await {
                Ok((status, _)) if is_temporary(status) => format!("server returned {status}"),
                Ok(answer) => return Ok(answer),
                Err(e) => error_with_causes(&e),
            };
            let Some(wait) = waits_left.next() else {
                return Err(format!("{error} (tried {} times)", waits.len() + 1));
            };
            eprintln!("\n  {error}; trying again in {}s", wait.as_secs());
            tokio::time::sleep(*wait).await;
        }
    }

    /// Download one station-year of daily observations.
    ///
    /// The ECCC bulk endpoint requires `Month` and `Day=1` but ignores their values for
    /// daily data: it returns a single CSV covering the whole year (with empty
    /// temperatures for days not yet reported).
    /// Returns `Ok(None)` when the endpoint says there is no data for that station-year.
    async fn fetch_year_data(
        &self,
        station_id: i64,
        year: i64,
    ) -> Result<Option<Vec<DailyRecord>>, Box<dyn std::error::Error + Send + Sync>> {
        let station_id_str = station_id.to_string();
        let year_str = year.to_string();
        let request = self.client.get(&self.climate_data_url).query(&[
            ("format", "csv"),
            ("stationID", station_id_str.as_str()),
            ("Year", year_str.as_str()),
            // Month is required but ignored: any value returns the whole year.
            ("Month", "1"),
            ("Day", "1"),
            ("timeframe", "2"), // daily observations
            ("submit", "Download Data"),
        ]);
        let (status, body) = self.fetch(request, &self.retry.year_waits).await?;

        if status.is_redirection() {
            // ECCC redirects to its search page when a station-year has no data.
            return Ok(None);
        }
        if !status.is_success() {
            return Err(format!("unexpected status {}", status).into());
        }

        let records = parse_daily_csv(&body)?;
        if records.is_empty() {
            Ok(None)
        } else {
            Ok(Some(records))
        }
    }

    /// Recompute the aggregate recommendation row in `data` for each active station
    /// from its stored per-year results.
    fn recompute_aggregates(
        &self,
        active_ids: &[i64],
        current_year: i64,
    ) -> Result<usize, Box<dyn std::error::Error>> {
        let since_year = current_year - (WINDOW_YEARS - 1);
        let mut updated = 0;

        for &station_id in active_ids {
            let yearly = self.db.get_yearly_data(station_id, since_year)?;
            if yearly.is_empty() {
                continue;
            }

            let summer_summary = summarize_season(&yearly_dates(&yearly, |row| {
                row.switch_to_summer.as_deref()
            }));
            let winter_summary = summarize_season(&yearly_dates(&yearly, |row| {
                row.switch_to_winter.as_deref()
            }));

            let summer = summer_summary
                .typical_date
                .map(|date| date.format("%Y-%m-%d").to_string());
            let winter = winter_summary
                .typical_date
                .map(|date| date.format("%Y-%m-%d").to_string());

            let mut outliers = stored_outliers(SEASON_SUMMER, &summer_summary);
            outliers.extend(stored_outliers(SEASON_WINTER, &winter_summary));
            let outliers_json = if outliers.is_empty() {
                None
            } else {
                Some(serde_json::to_string(&outliers)?)
            };

            self.db.upsert_data(
                station_id,
                current_year,
                summer.as_deref(),
                winter.as_deref(),
                outliers_json.as_deref(),
            )?;
            updated += 1;
        }

        Ok(updated)
    }

    fn parse_dly_date(date_str: &str) -> Option<NaiveDateTime> {
        NaiveDateTime::parse_from_str(date_str, "%Y-%m-%d %H:%M:%S")
            .ok()
            .or_else(|| {
                // Try parsing without time component
                NaiveDate::parse_from_str(date_str, "%Y-%m-%d")
                    .ok()
                    .and_then(|d| d.and_hms_opt(0, 0, 0))
            })
    }

    fn year_from_date(date_str: &str) -> Option<i64> {
        date_str.get(..4)?.parse::<i64>().ok()
    }

    /// Check if a station is still active (reported data within the last week)
    fn is_station_active(dly_last_date: Option<&str>, today: NaiveDate) -> bool {
        let Some(date_str) = dly_last_date else {
            return false; // No date means not active
        };
        let Some(last_date) = Self::parse_dly_date(date_str) else {
            return false; // Couldn't parse date
        };

        let cutoff = (today - Duration::days(7))
            .and_hms_opt(0, 0, 0)
            .expect("valid midnight");
        last_date >= cutoff
    }

    /// Check if a station has at least 5 years of data
    fn has_sufficient_data(dly_first_date: Option<&str>, dly_last_date: Option<&str>) -> bool {
        let Some(first_str) = dly_first_date else {
            return false;
        };
        let Some(last_str) = dly_last_date else {
            return false;
        };

        let Some(first_date) = Self::parse_dly_date(first_str) else {
            return false;
        };
        let Some(last_date) = Self::parse_dly_date(last_str) else {
            return false;
        };

        // Check if the difference is at least 5 years (1825 days to account for leap years)
        let five_years = Duration::days(1825);
        (last_date - first_date) >= five_years
    }
}

async fn fetch_once(request: RequestBuilder) -> reqwest::Result<(StatusCode, String)> {
    let response = request.send().await?;
    Ok((response.status(), response.text().await?))
}

/// Whether the same request may work if sent again.
fn is_temporary(status: StatusCode) -> bool {
    status.is_server_error() || status == StatusCode::TOO_MANY_REQUESTS
}

/// The error followed by its causes. `reqwest` errors leave the cause out of their own
/// message, which hides whether a request timed out or was refused.
fn error_with_causes(error: &dyn std::error::Error) -> String {
    let mut message = error.to_string();
    let mut source = error.source();
    while let Some(cause) = source {
        message.push_str(&format!(": {cause}"));
        source = cause.source();
    }
    message
}

fn allowed_failures(downloads: usize) -> usize {
    (downloads * MAX_FAILED_PERCENT / 100).max(MIN_ALLOWED_FAILURES)
}

/// Work out which years in the analysis window still need downloading.
///
/// * years without a recorded fetch (new stations, the new year) are fetched;
/// * the current year is fetched again when the station's `DLY_LAST_DATE` moved,
///   because more days of the same year have arrived;
/// * the previous year is fetched once more after January 1st when it was last fetched
///   before the year ended, to pick up late-arriving observations;
/// * `full_refresh` ignores all of the above and re-downloads the whole window.
fn plan_years(
    first_year: i64,
    current_year: i64,
    data_changed: bool,
    fetched_on: &HashMap<i64, NaiveDate>,
    full_refresh: bool,
) -> Vec<i64> {
    let window_start = (current_year - (WINDOW_YEARS - 1)).max(first_year);
    let finalized_before = NaiveDate::from_yo_opt(current_year as i32, 1).expect("valid date");

    (window_start..=current_year)
        .filter(|year| {
            if full_refresh {
                return true;
            }
            match fetched_on.get(year) {
                None => true,
                Some(fetched) => {
                    if *year == current_year {
                        data_changed
                    } else if *year == current_year - 1 {
                        *fetched < finalized_before
                    } else {
                        false
                    }
                }
            }
        })
        .collect()
}

/// A single day of observations.
#[derive(Debug, Clone, PartialEq)]
struct DailyRecord {
    date: NaiveDate,
    mean_temp: Option<f64>,
}

/// Parse an ECCC daily-data CSV export into sorted daily records.
fn parse_daily_csv(
    body: &str,
) -> Result<Vec<DailyRecord>, Box<dyn std::error::Error + Send + Sync>> {
    let trimmed = body.trim_start_matches('\u{feff}').trim_start();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    if trimmed.starts_with('<') {
        return Err("received HTML instead of CSV".into());
    }

    let mut reader = csv::Reader::from_reader(body.as_bytes());
    let headers = reader
        .headers()
        .map_err(|e| format!("invalid CSV header: {}", e))?;
    let date_idx = headers
        .iter()
        .position(|h| h.trim_start_matches('\u{feff}') == "Date/Time")
        .ok_or("CSV is missing the Date/Time column")?;
    let temp_idx = headers
        .iter()
        .position(|h| h == "Mean Temp (°C)")
        .ok_or("CSV is missing the Mean Temp (°C) column")?;

    let mut by_date: BTreeMap<NaiveDate, Option<f64>> = BTreeMap::new();
    for record in reader.records() {
        let record = record.map_err(|e| format!("invalid CSV row: {}", e))?;
        let Some(date_str) = record.get(date_idx) else {
            continue;
        };
        let Ok(date) = NaiveDate::parse_from_str(date_str.trim(), "%Y-%m-%d") else {
            continue;
        };
        let mean_temp = record.get(temp_idx).and_then(|s| {
            let s = s.trim();
            if s.is_empty() || s == "M" {
                None
            } else {
                s.parse::<f64>().ok()
            }
        });
        by_date.insert(date, mean_temp);
    }

    Ok(by_date
        .into_iter()
        .map(|(date, mean_temp)| DailyRecord { date, mean_temp })
        .collect())
}

/// Length of the trailing temperature window used to decide that the season has
/// settled above or below 7°C.
pub const SUSTAINED_WINDOW_DAYS: usize = 7;
/// Minimum observed daily means required in the window (tolerates short gaps).
pub const MIN_OBSERVED_WINDOW_DAYS: usize = 5;
/// Daily mean temperature threshold for winter tire compounds.
pub const TEMPERATURE_THRESHOLD_C: f64 = 7.0;

/// Mean temperature over the trailing window of calendar days ending at `idx`.
///
/// Returns `None` when fewer than [`MIN_OBSERVED_WINDOW_DAYS`] days in the window
/// have an observed mean.
fn trailing_window_mean(sorted: &[&DailyRecord], idx: usize) -> Option<f64> {
    let end = sorted[idx].date;
    let start = end - Duration::days(SUSTAINED_WINDOW_DAYS as i64 - 1);
    let mut sum = 0.0;
    let mut observed = 0usize;

    for record in sorted[..=idx].iter().rev() {
        if record.date < start {
            break;
        }
        if let Some(temp) = record.mean_temp {
            sum += temp;
            observed += 1;
        }
    }

    if observed >= MIN_OBSERVED_WINDOW_DAYS {
        Some(sum / observed as f64)
    } else {
        None
    }
}

/// Compute one year's tire swap dates from that year's daily observations.
///
/// Both dates use the trailing 7-day mean temperature so an isolated cold day does
/// not flip the season:
///
/// * Summer: the day after the last day in the first half of the year whose trailing
///   7-day mean is below 7°C.
/// * Winter: the first day from July onwards whose trailing 7-day mean is below 7°C.
fn compute_switch_dates(records: &[DailyRecord]) -> (Option<NaiveDate>, Option<NaiveDate>) {
    let mut sorted: Vec<&DailyRecord> = records.iter().collect();
    sorted.sort_by_key(|r| r.date);
    let window_means: Vec<Option<f64>> = (0..sorted.len())
        .map(|idx| trailing_window_mean(&sorted, idx))
        .collect();

    // Summer: the day after the last sustained below-7 window in spring.
    let mut last_cold_window_in_spring = None;
    for (idx, record) in sorted.iter().enumerate() {
        if record.date.ordinal() <= 180
            && window_means[idx].is_some_and(|mean| mean < TEMPERATURE_THRESHOLD_C)
        {
            last_cold_window_in_spring = Some(idx);
        }
    }
    let switch_to_summer = last_cold_window_in_spring.and_then(|idx| {
        let next = sorted.get(idx + 1)?;
        // Only a real transition when a later day in the year has been observed. A
        // partial year that still ends in winter has blank days after the latest
        // observation and must not produce a "switch to summer" for the next day.
        let has_later_observation = sorted[idx + 1..]
            .iter()
            .any(|record| record.mean_temp.is_some());
        has_later_observation.then_some(next.date)
    });

    // Winter: the first sustained below-7 window from July onwards.
    let mut switch_to_winter = None;
    for (idx, record) in sorted.iter().enumerate() {
        if record.date.ordinal() >= 182
            && window_means[idx].is_some_and(|mean| mean < TEMPERATURE_THRESHOLD_C)
        {
            switch_to_winter = Some(record.date);
            break;
        }
    }

    (switch_to_summer, switch_to_winter)
}

/// Parse the stored "YYYY-MM-DD" switch dates for one season into dated points.
fn yearly_dates(
    yearly: &[YearlyData],
    pick: impl Fn(&YearlyData) -> Option<&str>,
) -> Vec<YearlyDate> {
    yearly
        .iter()
        .filter_map(|row| {
            let raw = pick(row)?;
            let date = NaiveDate::parse_from_str(raw, "%Y-%m-%d").ok()?;
            Some(YearlyDate {
                year: row.year,
                date,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(y: i32, m: u32, day: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, day).unwrap()
    }

    fn rec(y: i32, m: u32, day: u32, temp: Option<f64>) -> DailyRecord {
        DailyRecord {
            date: d(y, m, day),
            mean_temp: temp,
        }
    }

    /// Full year of daily records with temperatures from `temp(date)`.
    fn year_with(year: i32, temp: impl Fn(NaiveDate) -> Option<f64>) -> Vec<DailyRecord> {
        let mut records = Vec::new();
        let mut date = d(year, 1, 1);
        while date.year() == year {
            records.push(DailyRecord {
                date,
                mean_temp: temp(date),
            });
            date += Duration::days(1);
        }
        records
    }

    #[test]
    fn test_compute_switch_dates_uses_sustained_crossings() {
        // Cold (4°C) through May 5, warm (10°C) May 6 to Sep 30, cold (4°C) from Oct 1.
        // An isolated cold day (May 20 at 5°C) must not move the spring switch.
        let records = year_with(2025, |date| {
            if date == d(2025, 5, 20) {
                Some(5.0)
            } else if (date.month(), date.day()) <= (5, 5) || date.month() >= 10 {
                Some(4.0)
            } else {
                Some(10.0)
            }
        });

        let (summer, winter) = compute_switch_dates(&records);
        // Last day whose trailing 7-day mean is below 7°C is May 8; switch May 9.
        assert_eq!(summer, Some(d(2025, 5, 9)));
        // First day whose trailing 7-day mean is below 7°C is Oct 4.
        assert_eq!(winter, Some(d(2025, 10, 4)));
    }

    #[test]
    fn test_compute_switch_dates_handles_missing_temps_and_partial_year() {
        // Winter still ongoing: not enough observed days for a window yet.
        let records = vec![rec(2026, 1, 1, Some(-5.0)), rec(2026, 1, 2, Some(-6.0))];
        assert_eq!(compute_switch_dates(&records), (None, None));

        // Partial year whose CSV has blank temperatures after the latest observation.
        let records = year_with(2026, |date| {
            if date <= d(2026, 1, 12) {
                Some(-5.0)
            } else {
                None
            }
        });
        let (summer, winter) = compute_switch_dates(&records);
        assert_eq!(summer, None);
        assert_eq!(winter, None);

        // Spring done, fall not started yet (temps blank after mid-July).
        let records = year_with(2026, |date| {
            if date <= d(2026, 4, 30) {
                Some(4.0)
            } else if date <= d(2026, 7, 15) {
                Some(15.0)
            } else {
                None
            }
        });
        let (summer, winter) = compute_switch_dates(&records);
        assert_eq!(summer, Some(d(2026, 5, 2)));
        assert_eq!(winter, None);
    }

    #[test]
    fn test_trailing_window_tolerates_missing_days() {
        // Cold through May 5 with one missing day (Apr 28), warm (12°C) from May 6.
        let records = year_with(2025, |date| {
            if date == d(2025, 4, 28) {
                None
            } else if (date.month(), date.day()) <= (5, 5) {
                Some(3.0)
            } else {
                Some(12.0)
            }
        });

        let (summer, winter) = compute_switch_dates(&records);
        // Last day whose trailing 7-day mean is below 7°C is May 8; switch May 9.
        assert_eq!(summer, Some(d(2025, 5, 9)));
        assert_eq!(winter, None);
    }

    #[test]
    fn test_plan_years_first_run_downloads_whole_window() {
        let years = plan_years(2015, 2026, true, &HashMap::new(), false);
        assert_eq!(years, vec![2021, 2022, 2023, 2024, 2025, 2026]);
    }

    #[test]
    fn test_plan_years_clips_window_to_station_history() {
        let years = plan_years(2023, 2026, true, &HashMap::new(), false);
        assert_eq!(years, vec![2023, 2024, 2025, 2026]);
    }

    #[test]
    fn test_plan_years_unchanged_station_is_skipped() {
        let fetched: HashMap<i64, NaiveDate> =
            (2021..=2026).map(|year| (year, d(2026, 12, 17))).collect();
        let years = plan_years(2015, 2026, false, &fetched, false);
        assert!(years.is_empty());
    }

    #[test]
    fn test_plan_years_changed_station_only_refetches_current_year() {
        let fetched: HashMap<i64, NaiveDate> =
            (2021..=2026).map(|year| (year, d(2026, 12, 17))).collect();
        let years = plan_years(2015, 2026, true, &fetched, false);
        assert_eq!(years, vec![2026]);
    }

    #[test]
    fn test_plan_years_refetches_previous_year_fetched_before_year_end() {
        let mut fetched: HashMap<i64, NaiveDate> =
            (2021..=2025).map(|year| (year, d(2026, 12, 17))).collect();
        // 2025 was last fetched while it was still the current year.
        fetched.insert(2025, d(2025, 12, 20));
        fetched.insert(2026, d(2026, 12, 17));

        // In January 2027, 2026 is the previous year and was last fetched before Jan 1,
        // so it is finalized together with the missing 2027.
        let years = plan_years(2015, 2027, true, &fetched, false);
        assert_eq!(years, vec![2026, 2027]);
    }

    #[test]
    fn test_plan_years_previous_year_not_refetched_after_finalization() {
        let mut fetched: HashMap<i64, NaiveDate> =
            (2021..=2027).map(|year| (year, d(2026, 12, 17))).collect();
        // 2026 was last fetched on 2027-01-05, after the year ended: no second fetch.
        fetched.insert(2026, d(2027, 1, 5));

        assert_eq!(plan_years(2015, 2027, true, &fetched, false), vec![2027]);
        assert!(plan_years(2015, 2027, false, &fetched, false).is_empty());
    }

    #[test]
    fn test_plan_years_full_refresh_ignores_fetch_state() {
        let fetched: HashMap<i64, NaiveDate> =
            (2021..=2026).map(|year| (year, d(2026, 12, 17))).collect();
        let years = plan_years(2015, 2026, false, &fetched, true);
        assert_eq!(years, vec![2021, 2022, 2023, 2024, 2025, 2026]);
    }

    #[test]
    fn test_recompute_aggregates_excludes_outlier_year_and_stores_it() {
        let db = Database::new_in_memory().unwrap();
        db.initialize_schema().unwrap();
        db.insert_station(1, &"Station 1".to_string(), -79.4, 43.7, None, None, None)
            .unwrap();

        // 2021 was a late-spring outlier at this station; the other five years cluster
        // around late April / early May.
        let summer_years = [
            (2021, "2021-05-29"),
            (2022, "2022-04-29"),
            (2023, "2023-05-18"),
            (2024, "2024-04-27"),
            (2025, "2025-04-21"),
            (2026, "2026-05-07"),
        ];
        for (year, summer) in summer_years {
            db.upsert_yearly_data(1, year, Some(summer), Some("2021-10-20"))
                .unwrap();
        }

        let aggregator = Aggregator::with_urls(&db, "http://unused", "http://unused");
        let updated = aggregator.recompute_aggregates(&[1], 2026).unwrap();
        assert_eq!(updated, 1);

        let data = db.get_data_by_station(1).unwrap();
        assert_eq!(data.len(), 1);
        assert_eq!(data[0].year, 2026);
        assert_eq!(data[0].switch_to_summer.as_deref(), Some("2023-05-02"));
        let outliers = data[0].outliers.as_deref().expect("outliers stored");
        let parsed: Vec<serde_json::Value> = serde_json::from_str(outliers).unwrap();
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0]["season"], "summer");
        assert_eq!(parsed[0]["year"], 2021);
        assert_eq!(parsed[0]["date"], "2021-05-29");
        assert_eq!(parsed[0]["deviation_days"], 26);
    }

    #[test]
    fn test_parse_daily_csv() {
        let csv = "\u{feff}\"Longitude (x)\",\"Latitude (y)\",\"Station Name\",\"Climate ID\",\"Date/Time\",\"Year\",\"Month\",\"Day\",\"Data Quality\",\"Max Temp (°C)\",\"Max Temp Flag\",\"Min Temp (°C)\",\"Min Temp Flag\",\"Mean Temp (°C)\",\"Mean Temp Flag\"\r\n\"-83.09\",\"42.10\",\"AMHERSTBURG\",\"6130257\",\"2025-01-01\",\"2025\",\"01\",\"01\",\"\",\"3.0\",\"\",\"0.0\",\"\",\"1.5\",\"\"\r\n\"-83.09\",\"42.10\",\"AMHERSTBURG\",\"6130257\",\"2025-01-02\",\"2025\",\"01\",\"02\",\"\",\"-1.5\",\"\",\"-2.5\",\"\",\"M\",\"\"\r\n";

        let records = parse_daily_csv(csv).unwrap();
        assert_eq!(
            records,
            vec![
                DailyRecord {
                    date: d(2025, 1, 1),
                    mean_temp: Some(1.5)
                },
                DailyRecord {
                    date: d(2025, 1, 2),
                    mean_temp: None
                },
            ]
        );

        assert!(parse_daily_csv("<html>oops</html>").is_err());
        assert!(parse_daily_csv("").unwrap().is_empty());
    }

    #[test]
    fn test_decode_station_coordinate() {
        // Real values from the ECCC climate-stations GeoJSON, cross-checked with the
        // decimal coordinates in the daily bulk CSV headers.
        assert!((decode_station_coordinate(421632000) - 42.2755556).abs() < 1e-6);
        assert!((decode_station_coordinate(-825720000) - -82.9555556).abs() < 1e-6);
        assert!((decode_station_coordinate(483424030) - 48.5733417).abs() < 1e-6);
        assert!((decode_station_coordinate(-1232331660) - -123.3921278).abs() < 1e-6);
        assert!((decode_station_coordinate(423052062) - 42.5144617).abs() < 1e-6);
        assert!((decode_station_coordinate(-813810092) - -81.6361367).abs() < 1e-6);
        // Three-digit longitude west of 100°W and a whole-degree value.
        assert!((decode_station_coordinate(-1410000000) - -141.0).abs() < 1e-9);
        assert!((decode_station_coordinate(450000000) - 45.0).abs() < 1e-9);
    }

    #[test]
    fn test_station_filters() {
        let today = d(2026, 12, 17);
        assert!(Aggregator::is_station_active(
            Some("2026-12-15 12:30:09"),
            today
        ));
        assert!(!Aggregator::is_station_active(
            Some("2026-12-01 00:00:00"),
            today
        ));
        assert!(!Aggregator::is_station_active(None, today));

        assert!(Aggregator::has_sufficient_data(
            Some("2015-01-01 00:00:00"),
            Some("2026-12-15 00:00:00")
        ));
        assert!(!Aggregator::has_sufficient_data(
            Some("2024-01-01 00:00:00"),
            Some("2026-12-15 00:00:00")
        ));
    }

    #[test]
    fn allows_one_percent_of_downloads_to_fail() {
        assert_eq!(allowed_failures(5706), 57);
        assert_eq!(allowed_failures(951), 9);
        assert_eq!(allowed_failures(12), 5);
    }

    #[test]
    fn retries_only_temporary_statuses() {
        for status in [429, 500, 502, 503, 504] {
            assert!(is_temporary(StatusCode::from_u16(status).unwrap()));
        }
        for status in [200, 302, 400, 403, 404] {
            assert!(!is_temporary(StatusCode::from_u16(status).unwrap()));
        }
    }
}

//! Generate the static data bundle used by the serverless GitHub Pages build.
//!
//! The build reads a committed CSV of Canadian locations (`backend/data/locations.csv`)
//! and runs the same analyzer that powers `GET /api/optimal-dates` once per location.
//!
//! Output layout (written under `frontend/public/data` in CI):
//! - `locations.json`  index the browser searches (cities, provinces, FSA codes, coordinates)
//! - `r/<id>.json`     one `OptimalDatesResponse` per location, same JSON shape as the API
//!
//! Everything is read-only at runtime: the browser fetches static files, so there is no
//! server, no database and no per-request geocoding cost.

use crate::analyzer::Analyzer;
use crate::api::OptimalDatesResponse;
use crate::db::Database;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

/// Version of the generated index schema; bump when the shape changes.
pub const INDEX_VERSION: u32 = 1;

/// A location parsed from the committed locations CSV.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct LocationInput {
    pub id: String,
    pub city: String,
    pub province: String,
    #[serde(default)]
    pub postal_code: String,
    pub lat: f64,
    pub lon: f64,
    #[serde(default)]
    pub population: u32,
}

/// One entry of `locations.json`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct IndexEntry {
    pub id: String,
    pub city: String,
    pub province: String,
    pub postal_code: Option<String>,
    pub lat: f64,
    pub lon: f64,
    pub population: u32,
}

#[derive(Debug, Serialize)]
struct LocationIndexFile {
    version: u32,
    locations: Vec<IndexEntry>,
}

/// Counters describing a precompute run.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct PrecomputeStats {
    pub locations: usize,
    pub written: usize,
    pub without_station_data: usize,
}

/// Location ids become file names, so keep them to a safe, lowercase charset.
pub fn is_valid_location_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// Parse and validate the locations CSV content.
pub fn parse_locations(contents: &str) -> Result<Vec<LocationInput>, String> {
    let mut rdr = csv::ReaderBuilder::new()
        .trim(csv::Trim::All)
        .from_reader(contents.as_bytes());
    let headers = rdr
        .headers()
        .map_err(|e| format!("invalid locations CSV header: {e}"))?
        .clone();
    for required in ["id", "city", "province", "lat", "lon"] {
        if !headers.iter().any(|h| h == required) {
            return Err(format!(
                "locations CSV is missing required column '{required}'"
            ));
        }
    }

    let mut locations = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for (line, record) in rdr.deserialize::<LocationInput>().enumerate() {
        let loc = record.map_err(|e| format!("locations CSV row {}: {e}", line + 2))?;
        if !is_valid_location_id(&loc.id) {
            return Err(format!(
                "locations CSV row {}: invalid id '{}' (use lowercase letters, digits, '-')",
                line + 2,
                loc.id
            ));
        }
        if !seen.insert(loc.id.clone()) {
            return Err(format!(
                "locations CSV row {}: duplicate id '{}'",
                line + 2,
                loc.id
            ));
        }
        if !(-90.0..=90.0).contains(&loc.lat) || !(-180.0..=180.0).contains(&loc.lon) {
            return Err(format!(
                "locations CSV row {}: coordinates ({}, {}) out of range",
                line + 2,
                loc.lat,
                loc.lon
            ));
        }
        if loc.city.trim().is_empty() || loc.province.trim().is_empty() {
            return Err(format!(
                "locations CSV row {}: city and province are required",
                line + 2
            ));
        }
        locations.push(loc);
    }

    if locations.is_empty() {
        return Err("locations CSV contains no rows".to_string());
    }
    Ok(locations)
}

pub fn read_locations(path: &Path) -> Result<Vec<LocationInput>, String> {
    let contents = fs::read_to_string(path)
        .map_err(|e| format!("failed to read locations CSV {}: {e}", path.display()))?;
    parse_locations(&contents)
}

/// Precompute a recommendation for every location and write the static data bundle.
pub fn run(
    db: &Database,
    locations_path: &Path,
    out_dir: &Path,
    num_stations: usize,
) -> Result<PrecomputeStats, String> {
    if !(1..=20).contains(&num_stations) {
        return Err("num_stations must be between 1 and 20".to_string());
    }

    let locations = read_locations(locations_path)?;
    let analyzer = Analyzer::new(db).map_err(|e| format!("failed to create analyzer: {e}"))?;

    let results_dir = out_dir.join("r");
    if results_dir.exists() {
        fs::remove_dir_all(&results_dir)
            .map_err(|e| format!("failed to clear {}: {e}", results_dir.display()))?;
    }
    fs::create_dir_all(&results_dir)
        .map_err(|e| format!("failed to create {}: {e}", results_dir.display()))?;

    let mut entries = Vec::with_capacity(locations.len());
    let mut stats = PrecomputeStats {
        locations: locations.len(),
        ..Default::default()
    };

    for (index, loc) in locations.iter().enumerate() {
        let recommendation = analyzer
            .analyze(loc.lat, loc.lon, num_stations)
            .map_err(|e| format!("analysis failed for '{}': {e}", loc.id))?;
        let response = OptimalDatesResponse::from(recommendation);

        if response.switch_to_summer.is_none() && response.switch_to_winter.is_none() {
            stats.without_station_data += 1;
        }

        let json = serde_json::to_string(&response)
            .map_err(|e| format!("failed to serialize '{}': {e}", loc.id))?;
        let path = results_dir.join(format!("{}.json", loc.id));
        fs::write(&path, json).map_err(|e| format!("failed to write {}: {e}", path.display()))?;
        stats.written += 1;

        let postal_code = {
            let trimmed = loc.postal_code.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_uppercase())
            }
        };
        entries.push(IndexEntry {
            id: loc.id.clone(),
            city: loc.city.clone(),
            province: loc.province.clone(),
            postal_code,
            lat: loc.lat,
            lon: loc.lon,
            population: loc.population,
        });

        if (index + 1) % 500 == 0 {
            eprintln!("precomputed {}/{} locations", index + 1, locations.len());
        }
    }

    let index_file = LocationIndexFile {
        version: INDEX_VERSION,
        locations: entries,
    };
    let index_json = serde_json::to_string(&index_file)
        .map_err(|e| format!("failed to serialize location index: {e}"))?;
    let index_path = out_dir.join("locations.json");
    fs::write(&index_path, index_json)
        .map_err(|e| format!("failed to write {}: {e}", index_path.display()))?;

    Ok(stats)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT_TMP: AtomicU64 = AtomicU64::new(0);

    fn temp_dir() -> std::path::PathBuf {
        let n = NEXT_TMP.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir().join(format!(
            "tireswap-precompute-test-{}-{}",
            std::process::id(),
            n
        ))
    }

    const SAMPLE_CSV: &str = "id,city,province,postal_code,lat,lon,population\n\
        c-1,Ottawa,ON,,45.42094,-75.69244,934243\n\
        f-k1a,Gatineau,QC,K1A,45.4207,-75.7023,0\n";

    #[test]
    fn parses_cities_and_fsas() {
        let locations = parse_locations(SAMPLE_CSV).unwrap();
        assert_eq!(locations.len(), 2);
        assert_eq!(locations[0].id, "c-1");
        assert_eq!(locations[0].population, 934243);
        assert_eq!(locations[1].postal_code, "K1A");
        assert_eq!(locations[1].population, 0);
    }

    #[test]
    fn rejects_invalid_and_duplicate_ids() {
        let bad = "id,city,province,postal_code,lat,lon,population\n\
            ../evil,Nowhere,ON,,45.0,-75.0,0\n";
        assert!(parse_locations(bad).unwrap_err().contains("invalid id"));

        let dup = "id,city,province,postal_code,lat,lon,population\n\
            c-1,A,ON,,45.0,-75.0,0\n\
            c-1,B,ON,,46.0,-76.0,0\n";
        assert!(parse_locations(dup).unwrap_err().contains("duplicate id"));

        let out_of_range = "id,city,province,postal_code,lat,lon,population\n\
            c-1,A,ON,,95.0,-75.0,0\n";
        assert!(
            parse_locations(out_of_range)
                .unwrap_err()
                .contains("out of range")
        );
    }

    #[test]
    fn writes_index_and_one_result_per_location() {
        let db = Database::new_in_memory().unwrap();
        db.initialize_schema().unwrap();

        let dir = temp_dir();
        fs::create_dir_all(&dir).unwrap();
        let csv_path = dir.join("locations.csv");
        fs::write(&csv_path, SAMPLE_CSV).unwrap();
        let out_dir = dir.join("data");

        let stats = run(&db, &csv_path, &out_dir, 5).unwrap();
        assert_eq!(stats.locations, 2);
        assert_eq!(stats.written, 2);
        assert_eq!(stats.without_station_data, 2);

        let index: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(out_dir.join("locations.json")).unwrap())
                .unwrap();
        assert_eq!(index["version"], INDEX_VERSION);
        assert_eq!(index["locations"].as_array().unwrap().len(), 2);
        assert_eq!(
            index["locations"][0]["postal_code"],
            serde_json::Value::Null
        );
        assert_eq!(index["locations"][1]["postal_code"], "K1A");

        let result: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(out_dir.join("r/c-1.json")).unwrap()).unwrap();
        assert_eq!(result["latitude"], 45.42094);
        assert!(result["switch_to_summer"].is_null());
        assert_eq!(result["stations"]["returned"], 0);
        assert!(out_dir.join("r/f-k1a.json").exists());

        fs::remove_dir_all(&dir).unwrap();
    }
}

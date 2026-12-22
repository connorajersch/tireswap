//! Generate the static data bundle used by the serverless site build.
//!
//! The build reads a committed CSV of Canadian locations (`backend/data/locations.csv`)
//! and runs the same analyzer that powers `GET /api/optimal-dates` once per location.
//!
//! Output layout (written under `frontend/public/data` in CI):
//! - `locations.json`  index the browser searches (cities, provinces, FSA codes, coordinates)
//! - `r/<id>.json`     one `OptimalDatesResponse` per location, same JSON shape as the API
//! - `postal.json`     towns for each postal code, loaded when someone types one
//! - `map.json`        swap days for every hexagon tile on the Explore Canada map
//!
//! Everything is read-only at runtime: the browser fetches static files, so there is no
//! server, no database and no per-request geocoding cost.

use crate::analyzer::{Analyzer, parse_date_to_day_of_year};
use crate::api::OptimalDatesResponse;
use crate::db::Database;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::Path;

/// Version of the generated index schema; bump when the shape changes.
///
/// Version 2 added `summer_day` and `winter_day`, so the map and the search box can use
/// the swap dates without fetching one file per location.
pub const INDEX_VERSION: u32 = 2;

/// Version of the generated postal code schema; bump when the shape changes.
pub const POSTAL_VERSION: u32 = 1;

/// Version of the generated map schema; bump when the shape changes.
pub const MAP_VERSION: u32 = 1;

/// Maximum share of locations allowed to be missing a summer or winter date
/// before the static bundle is rejected. A healthy full build (all 3,287
/// locations against a complete station database) has 0 missing dates; the
/// 5% allowance covers a handful of remote locations whose nearest stations
/// lack one season, while still blocking a dateless deploy after a failed
/// weather update.
const MAX_MISSING_DATE_PERCENT: usize = 5;

/// Map space the tiles were laid out in (see `scripts/build_map_tiles.mjs`).
const MAP_WIDTH: u32 = 1000;
const MAP_HEIGHT: u32 = 860;
const MAP_TILE_SIZE: f64 = 9.6;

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
    /// Metres above sea level; blank when GeoNames has no value.
    #[serde(default)]
    pub elevation: Option<f64>,
}

/// Location ids for each postal code, best match first. Keys are the first three
/// characters ("N0R") or, in rural areas, a full code ("N0R1B0").
pub type PostalTowns = BTreeMap<String, Vec<String>>;

#[derive(Debug, Deserialize)]
struct PostalRow {
    postal_code: String,
    /// Separated by spaces.
    location_ids: String,
}

#[derive(Debug, Serialize)]
struct PostalFile {
    version: u32,
    codes: PostalTowns,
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
    /// Day of the (non-leap) year to switch to summer tires, 1 to 365.
    pub summer_day: Option<u32>,
    /// Day of the (non-leap) year to switch to winter tires, 1 to 365.
    pub winter_day: Option<u32>,
}

#[derive(Debug, Serialize)]
struct LocationIndexFile {
    version: u32,
    locations: Vec<IndexEntry>,
}

/// A map tile parsed from the committed tiles CSV.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct TileInput {
    pub x: u32,
    pub y: u32,
    pub lat: f64,
    pub lon: f64,
}

#[derive(Debug, Serialize)]
struct MapFile {
    version: u32,
    width: u32,
    height: u32,
    tile_size: f64,
    /// `[x, y, summer_day, winter_day]` per tile; arrays keep the file small.
    tiles: Vec<(u32, u32, Option<u32>, Option<u32>)>,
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

/// Parse the postal towns CSV; every id has to be one of `locations`.
pub fn parse_postal_towns(
    contents: &str,
    locations: &[LocationInput],
) -> Result<PostalTowns, String> {
    let known: HashSet<&str> = locations.iter().map(|loc| loc.id.as_str()).collect();
    let mut rdr = csv::Reader::from_reader(contents.as_bytes());
    let mut codes = PostalTowns::new();
    for (line, record) in rdr.deserialize::<PostalRow>().enumerate() {
        let line = line + 2;
        let row = record.map_err(|e| format!("postal towns CSV row {line}: {e}"))?;
        let ids: Vec<String> = row.location_ids.split(' ').map(str::to_string).collect();
        if let Some(id) = ids.iter().find(|id| !known.contains(id.as_str())) {
            return Err(format!(
                "postal towns CSV row {line}: unknown location id '{id}'"
            ));
        }
        codes.insert(row.postal_code, ids);
    }
    if codes.is_empty() {
        return Err("postal towns CSV contains no rows".to_string());
    }
    Ok(codes)
}

pub fn read_postal_towns(path: &Path, locations: &[LocationInput]) -> Result<PostalTowns, String> {
    let contents = fs::read_to_string(path)
        .map_err(|e| format!("failed to read postal towns CSV {}: {e}", path.display()))?;
    parse_postal_towns(&contents, locations)
}

/// Write `postal.json`. Returns the number of postal codes written.
pub fn run_postal(
    postal_towns_path: &Path,
    locations_path: &Path,
    out_dir: &Path,
) -> Result<usize, String> {
    let codes = read_postal_towns(postal_towns_path, &read_locations(locations_path)?)?;
    let written = codes.len();
    let json = serde_json::to_string(&PostalFile {
        version: POSTAL_VERSION,
        codes,
    })
    .map_err(|e| format!("failed to serialize postal towns: {e}"))?;
    fs::create_dir_all(out_dir)
        .map_err(|e| format!("failed to create {}: {e}", out_dir.display()))?;
    let path = out_dir.join("postal.json");
    fs::write(&path, json).map_err(|e| format!("failed to write {}: {e}", path.display()))?;
    Ok(written)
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
            .analyze(loc.lat, loc.lon, loc.elevation, num_stations)
            .map_err(|e| format!("analysis failed for '{}': {e}", loc.id))?;
        let response = OptimalDatesResponse::from(recommendation);
        let summer_day = day_of_year(response.switch_to_summer.as_deref());
        let winter_day = day_of_year(response.switch_to_winter.as_deref());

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
            summer_day,
            winter_day,
        });

        if (index + 1) % 500 == 0 {
            eprintln!("precomputed {}/{} locations", index + 1, locations.len());
        }
    }

    let missing_dates = entries
        .iter()
        .filter(|entry| entry.summer_day.is_none() || entry.winter_day.is_none())
        .count();
    check_date_coverage(entries.len(), missing_dates)?;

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

fn day_of_year(date: Option<&str>) -> Option<u32> {
    date.and_then(parse_date_to_day_of_year)
}

/// Reject a bundle when too many locations lack a summer or winter date.
fn check_date_coverage(total: usize, missing_dates: usize) -> Result<(), String> {
    if missing_dates * 100 > total * MAX_MISSING_DATE_PERCENT {
        let share = if total == 0 {
            0.0
        } else {
            missing_dates as f64 * 100.0 / total as f64
        };
        return Err(format!(
            "refusing to write static data: {missing_dates} of {total} locations ({share:.1}%) \
             are missing a summer or winter date (limit {MAX_MISSING_DATE_PERCENT}%)"
        ));
    }
    Ok(())
}

/// Parse and validate the map tiles CSV content.
pub fn parse_tiles(contents: &str) -> Result<Vec<TileInput>, String> {
    let mut rdr = csv::ReaderBuilder::new()
        .trim(csv::Trim::All)
        .from_reader(contents.as_bytes());
    let mut tiles = Vec::new();
    for (line, record) in rdr.deserialize::<TileInput>().enumerate() {
        let tile = record.map_err(|e| format!("map tiles CSV row {}: {e}", line + 2))?;
        if !(-90.0..=90.0).contains(&tile.lat) || !(-180.0..=180.0).contains(&tile.lon) {
            return Err(format!(
                "map tiles CSV row {}: coordinates ({}, {}) out of range",
                line + 2,
                tile.lat,
                tile.lon
            ));
        }
        tiles.push(tile);
    }
    if tiles.is_empty() {
        return Err("map tiles CSV contains no rows".to_string());
    }
    Ok(tiles)
}

/// Analyze every map tile and write `map.json`. Returns the number of tiles written.
pub fn run_map(
    db: &Database,
    tiles_path: &Path,
    out_dir: &Path,
    num_stations: usize,
) -> Result<usize, String> {
    let contents = fs::read_to_string(tiles_path)
        .map_err(|e| format!("failed to read map tiles CSV {}: {e}", tiles_path.display()))?;
    let inputs = parse_tiles(&contents)?;
    let analyzer = Analyzer::new(db).map_err(|e| format!("failed to create analyzer: {e}"))?;

    let mut tiles = Vec::with_capacity(inputs.len());
    for tile in &inputs {
        let recommendation = analyzer
            // A tile covers a whole area, mountains included, so no elevation limit.
            .analyze(tile.lat, tile.lon, None, num_stations)
            .map_err(|e| format!("analysis failed for tile {},{}: {e}", tile.x, tile.y))?;
        tiles.push((
            tile.x,
            tile.y,
            day_of_year(recommendation.switch_to_summer.as_deref()),
            day_of_year(recommendation.switch_to_winter.as_deref()),
        ));
    }

    let written = tiles.len();
    let json = serde_json::to_string(&MapFile {
        version: MAP_VERSION,
        width: MAP_WIDTH,
        height: MAP_HEIGHT,
        tile_size: MAP_TILE_SIZE,
        tiles,
    })
    .map_err(|e| format!("failed to serialize map tiles: {e}"))?;
    fs::create_dir_all(out_dir)
        .map_err(|e| format!("failed to create {}: {e}", out_dir.display()))?;
    let path = out_dir.join("map.json");
    fs::write(&path, json).map_err(|e| format!("failed to write {}: {e}", path.display()))?;
    Ok(written)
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
        assert_eq!(locations[0].elevation, None);
    }

    #[test]
    fn parses_elevation_and_allows_blanks() {
        let locations = parse_locations(
            "id,city,province,postal_code,lat,lon,population,elevation\n\
             c-1,Burnaby,BC,,49.27,-122.95,249125,87\n\
             c-2,Summerside,PE,,46.39,-63.79,14829,\n",
        )
        .unwrap();
        assert_eq!(locations[0].elevation, Some(87.0));
        assert_eq!(locations[1].elevation, None);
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
        db.insert_station(1, &"OTTAWA".to_string(), -75.7, 45.4, None, None, None)
            .unwrap();
        db.upsert_data(1, 2026, Some("2023-04-24"), Some("2023-10-28"), None)
            .unwrap();

        let dir = temp_dir();
        fs::create_dir_all(&dir).unwrap();
        let csv_path = dir.join("locations.csv");
        fs::write(&csv_path, SAMPLE_CSV).unwrap();
        let out_dir = dir.join("data");

        let stats = run(&db, &csv_path, &out_dir, 5).unwrap();
        assert_eq!(stats.locations, 2);
        assert_eq!(stats.written, 2);
        assert_eq!(stats.without_station_data, 0);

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
        assert_eq!(index["locations"][0]["summer_day"], 114);
        assert_eq!(index["locations"][0]["winter_day"], 301);
        assert_eq!(index["locations"][1]["summer_day"], 114);
        assert_eq!(index["locations"][1]["winter_day"], 301);

        let result: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(out_dir.join("r/c-1.json")).unwrap()).unwrap();
        assert_eq!(result["latitude"], 45.42094);
        assert_eq!(result["switch_to_summer"], "April 24");
        assert_eq!(result["switch_to_winter"], "October 28");
        assert_eq!(result["stations"]["returned"], 1);
        assert!(out_dir.join("r/f-k1a.json").exists());

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn rejects_build_when_locations_are_missing_dates() {
        let db = Database::new_in_memory().unwrap();
        db.initialize_schema().unwrap();

        let dir = temp_dir();
        fs::create_dir_all(&dir).unwrap();
        let csv_path = dir.join("locations.csv");
        fs::write(&csv_path, SAMPLE_CSV).unwrap();
        let out_dir = dir.join("data");

        let err = run(&db, &csv_path, &out_dir, 5).unwrap_err();
        assert!(err.contains("missing a summer or winter date"), "{err}");
        assert!(err.contains("2 of 2 locations"), "{err}");
        assert!(!out_dir.join("locations.json").exists());

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn date_coverage_guard_allows_five_percent_missing() {
        assert!(check_date_coverage(100, 5).is_ok());
        assert!(check_date_coverage(100, 6).is_err());
        assert!(check_date_coverage(3287, 0).is_ok());
    }

    #[test]
    fn index_and_map_carry_swap_days() {
        let db = Database::new_in_memory().unwrap();
        db.initialize_schema().unwrap();
        db.insert_station(1, &"OTTAWA".to_string(), -75.7, 45.4, None, None, None)
            .unwrap();
        db.upsert_data(1, 2026, Some("2023-04-24"), Some("2023-10-28"), None)
            .unwrap();

        let dir = temp_dir();
        fs::create_dir_all(&dir).unwrap();
        let csv_path = dir.join("locations.csv");
        fs::write(&csv_path, SAMPLE_CSV).unwrap();
        let tiles_path = dir.join("map_tiles.csv");
        fs::write(&tiles_path, "x,y,lat,lon\n100,200,45.4,-75.7\n").unwrap();
        let out_dir = dir.join("data");

        run(&db, &csv_path, &out_dir, 5).unwrap();
        assert_eq!(run_map(&db, &tiles_path, &out_dir, 5).unwrap(), 1);

        let read = |name: &str| -> serde_json::Value {
            serde_json::from_str(&fs::read_to_string(out_dir.join(name)).unwrap()).unwrap()
        };
        let index = read("locations.json");
        assert_eq!(index["locations"][0]["summer_day"], 114);
        assert_eq!(index["locations"][0]["winter_day"], 301);
        let map = read("map.json");
        assert_eq!(map["version"], MAP_VERSION);
        assert_eq!(map["tiles"], serde_json::json!([[100, 200, 114, 301]]));

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn parses_postal_towns_and_rejects_unknown_ids() {
        let locations = parse_locations(SAMPLE_CSV).unwrap();
        let codes = parse_postal_towns(
            "postal_code,location_ids\nK1A,c-1 f-k1a\nK0A1A0,c-1\n",
            &locations,
        )
        .unwrap();
        assert_eq!(codes["K1A"], ["c-1", "f-k1a"]);
        assert_eq!(codes["K0A1A0"], ["c-1"]);

        assert!(
            parse_postal_towns("postal_code,location_ids\nK1A,c-9\n", &locations)
                .unwrap_err()
                .contains("unknown location id 'c-9'")
        );
        assert!(parse_postal_towns("postal_code,location_ids\n", &locations).is_err());
    }

    /// The committed files have to agree, or the static build fails.
    #[test]
    fn committed_postal_towns_match_the_committed_locations() {
        let data = Path::new(env!("CARGO_MANIFEST_DIR")).join("data");
        let locations = read_locations(&data.join("locations.csv")).unwrap();
        let codes = read_postal_towns(&data.join("postal_towns.csv"), &locations).unwrap();
        for loc in locations.iter().filter(|loc| !loc.postal_code.is_empty()) {
            assert!(codes.contains_key(&loc.postal_code), "{}", loc.postal_code);
        }

        // Winter tire rules differ by province, so a code must not lead across a border.
        // K1A is federal offices on both sides of the Ottawa River.
        let province_of = |id: &str| {
            let loc = locations.iter().find(|loc| loc.id == id).unwrap();
            loc.province.as_str()
        };
        for (code, ids) in codes.iter().filter(|(code, _)| *code != "K1A") {
            let first = province_of(&ids[0]);
            assert!(ids.iter().all(|id| province_of(id) == first), "{code}");
            if code.starts_with(['G', 'H', 'J']) {
                assert_eq!(first, "QC", "{code}");
            }
        }
    }

    #[test]
    fn rejects_bad_map_tiles() {
        assert!(
            parse_tiles("x,y,lat,lon\n1,2,95.0,-75.0\n")
                .unwrap_err()
                .contains("out of range")
        );
        assert!(
            parse_tiles("x,y,lat,lon\n")
                .unwrap_err()
                .contains("no rows")
        );
    }
}

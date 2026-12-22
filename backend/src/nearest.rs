use std::num::NonZeroUsize;

use crate::db::{Database, Station};
use kiddo::{ImmutableKdTree, SquaredEuclidean};
use rusqlite::Result;

const EARTH_RADIUS_KM: f64 = 6371.0;

/// Stations more than this far above a location are skipped: a ski hill next to a city
/// stays below 7 degrees for weeks longer than the city does.
pub const MAX_METRES_ABOVE_LOCATION: f64 = 300.0;

/// Structure to hold station information with spatial data
#[derive(Debug, Clone)]
pub struct StationWithDistance {
    pub id: i64,
    #[allow(dead_code)]
    pub name: String,
    #[allow(dead_code)]
    pub lon_x: f64,
    #[allow(dead_code)]
    pub lat_y: f64,
    pub distance_km: f64,
    #[allow(dead_code)]
    pub dly_first_date: Option<String>,
    #[allow(dead_code)]
    pub dly_last_date: Option<String>,
}

/// NearestStationFinder uses a k-d tree to efficiently find the closest weather station
/// to a given latitude and longitude using haversine distance.
pub struct NearestStationFinder {
    kdtree: ImmutableKdTree<f64, 2>,
    /// In the same order as the points in `kdtree`.
    stations: Vec<Station>,
}

impl NearestStationFinder {
    /// Create a new NearestStationFinder by loading all stations from the database
    ///
    /// # Arguments
    /// * `db` - Reference to the database connection
    ///
    /// # Returns
    /// * `Result<Self>` - A new NearestStationFinder instance or error
    pub fn new(db: &Database) -> Result<Self> {
        let stations = db.get_all_stations()?;

        // Raw [longitude, latitude]; the haversine distance is calculated during search.
        let points: Vec<[f64; 2]> = stations.iter().map(|s| [s.lon_x, s.lat_y]).collect();

        // kiddo assigns each point its index in the slice as the item value
        let kdtree = ImmutableKdTree::new_from_slice(&points)
            .map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))?;

        Ok(NearestStationFinder { kdtree, stations })
    }

    /// Calculate haversine distance between two points on Earth
    ///
    /// # Arguments
    /// * `lat1` - Latitude of first point in degrees
    /// * `lon1` - Longitude of first point in degrees
    /// * `lat2` - Latitude of second point in degrees
    /// * `lon2` - Longitude of second point in degrees
    ///
    /// # Returns
    /// * `f64` - Distance in kilometers
    fn haversine_distance(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
        let lat1_rad = lat1.to_radians();
        let lat2_rad = lat2.to_radians();
        let delta_lat = (lat2 - lat1).to_radians();
        let delta_lon = (lon2 - lon1).to_radians();

        let a = (delta_lat / 2.0).sin().powi(2)
            + lat1_rad.cos() * lat2_rad.cos() * (delta_lon / 2.0).sin().powi(2);
        let c = 2.0 * a.sqrt().atan2((1.0 - a).sqrt());

        EARTH_RADIUS_KM * c
    }

    /// Find the k nearest stations to the given coordinates
    ///
    /// # Arguments
    /// * `lat` - Target latitude in degrees
    /// * `lon` - Target longitude in degrees
    /// * `elevation_m` - Target height; stations more than `MAX_METRES_ABOVE_LOCATION`
    ///   above it are skipped. `None` keeps every station.
    /// * `k` - Number of nearest stations to return
    ///
    /// # Returns
    /// * `Vec<StationWithDistance>` - Vector of k nearest stations sorted by distance
    pub fn find_k_nearest(
        &self,
        lat: f64,
        lon: f64,
        elevation_m: Option<f64>,
        k: usize,
    ) -> Vec<StationWithDistance> {
        if self.stations.is_empty() || k == 0 {
            return vec![];
        }

        // Query more candidates from the k-d tree than we need, and widen the search
        // when the elevation limit rejects too many of them.
        let mut candidates = std::cmp::min(k * 3, self.stations.len());
        loop {
            let mut found = self.candidates(lat, lon, elevation_m, candidates);
            if found.len() >= k || candidates == self.stations.len() {
                found.sort_by(|a, b| a.distance_km.total_cmp(&b.distance_km));
                found.truncate(k);
                return found;
            }
            candidates = std::cmp::min(candidates * 2, self.stations.len());
        }
    }

    /// The `count` closest stations by raw coordinates, minus those too far above the
    /// location, with their real distances.
    fn candidates(
        &self,
        lat: f64,
        lon: f64,
        elevation_m: Option<f64>,
        count: usize,
    ) -> Vec<StationWithDistance> {
        self.kdtree
            .query(&[lon, lat])
            .nearest_n::<SquaredEuclidean<f64>>(
                NonZeroUsize::new(count).expect("count is non-zero"),
            )
            .execute()
            .iter()
            .filter_map(|neighbour| self.stations.get(neighbour.item as usize))
            .filter(|station| !is_too_high(station.elevation_m, elevation_m))
            .map(|station| StationWithDistance {
                id: station.id,
                name: station.name.clone(),
                lon_x: station.lon_x,
                lat_y: station.lat_y,
                distance_km: Self::haversine_distance(lat, lon, station.lat_y, station.lon_x),
                dly_first_date: station.dly_first_date.clone(),
                dly_last_date: station.dly_last_date.clone(),
            })
            .collect()
    }
}

/// Whether a station sits too far above a location to share its weather. Unknown
/// heights are kept.
fn is_too_high(station_m: Option<f64>, location_m: Option<f64>) -> bool {
    match (station_m, location_m) {
        (Some(station), Some(location)) => station - location > MAX_METRES_ABOVE_LOCATION,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_haversine_distance() {
        // Distance between New York and London (approximately 5570 km)
        let ny_lat = 40.7128;
        let ny_lon = -74.0060;
        let london_lat = 51.5074;
        let london_lon = -0.1278;

        let distance =
            NearestStationFinder::haversine_distance(ny_lat, ny_lon, london_lat, london_lon);

        // Allow for some tolerance in the calculation
        assert!(
            (distance - 5570.0).abs() < 100.0,
            "Distance was {}",
            distance
        );
    }

    #[test]
    fn test_haversine_same_point() {
        let lat = 45.0;
        let lon = -75.0;

        let distance = NearestStationFinder::haversine_distance(lat, lon, lat, lon);

        assert!(
            distance < 0.01,
            "Distance should be nearly zero but was {}",
            distance
        );
    }

    /// A city at sea level with a ski hill next to it and lowland stations further out.
    fn mountain_db() -> Database {
        let db = Database::new_in_memory().unwrap();
        db.initialize_schema().unwrap();
        let stations = [
            (1, "SKI HILL", 49.38, Some(1103.0)),
            (2, "HARBOUR", 49.10, Some(2.0)),
            (3, "UNKNOWN HEIGHT", 49.00, None),
            (4, "HILLSIDE", 48.90, Some(300.0)),
        ];
        for (id, name, lat, elevation) in stations {
            db.insert_station(id, &name.to_string(), -123.0, lat, None, None, elevation)
                .unwrap();
        }
        db
    }

    fn ids(stations: &[StationWithDistance]) -> Vec<i64> {
        stations.iter().map(|station| station.id).collect()
    }

    #[test]
    fn test_skips_stations_far_above_the_location() {
        let finder = NearestStationFinder::new(&mountain_db()).unwrap();

        // A station exactly 300 m up still counts.
        assert_eq!(ids(&finder.find_k_nearest(49.3, -123.0, Some(0.0), 1)), [2]);
        assert_eq!(
            ids(&finder.find_k_nearest(49.3, -123.0, Some(0.0), 5)),
            [2, 3, 4]
        );
    }

    #[test]
    fn test_keeps_mountain_stations_for_high_or_unknown_locations() {
        let finder = NearestStationFinder::new(&mountain_db()).unwrap();

        for elevation in [Some(900.0), None] {
            let found = finder.find_k_nearest(49.3, -123.0, elevation, 2);
            assert_eq!(ids(&found), [1, 2]);
        }
    }

    #[test]
    fn test_widens_the_search_past_rejected_stations() {
        let db = Database::new_in_memory().unwrap();
        db.initialize_schema().unwrap();
        for id in 1..=10 {
            let elevation = if id == 10 { 5.0 } else { 1000.0 };
            let lat = 49.0 + id as f64 / 100.0;
            db.insert_station(
                id,
                &format!("S{id}"),
                -123.0,
                lat,
                None,
                None,
                Some(elevation),
            )
            .unwrap();
        }
        let finder = NearestStationFinder::new(&db).unwrap();
        assert_eq!(
            ids(&finder.find_k_nearest(49.0, -123.0, Some(0.0), 1)),
            [10]
        );
    }
}

use rusqlite::{Connection, Result, params};
use std::path::Path;
use std::sync::Mutex;

/// Struct to represent climate data
#[derive(Debug, Clone)]
#[allow(dead_code)]
pub struct ClimateData {
    pub id: i64,
    pub station_id: i64,
    pub year: i64,
    pub switch_to_summer: Option<String>,
    pub switch_to_winter: Option<String>,
    /// JSON array of excluded outlier years (see `stats::StoredOutlier`).
    pub outliers: Option<String>,
}

/// Database struct to manage SQLite connections
pub struct Database {
    conn: Mutex<Connection>,
}

/// Computed tire swap dates for a single station and year
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct YearlyData {
    pub station_id: i64,
    pub year: i64,
    pub switch_to_summer: Option<String>,
    pub switch_to_winter: Option<String>,
}

/// Record that a station-year was successfully downloaded
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct YearFetch {
    pub year: i64,
    pub fetched_at: String,
}

/// Public client token metadata. The token hash is intentionally not exposed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClientToken {
    pub id: i64,
    pub name: String,
    pub rate_limit_per_minute: i64,
    pub created_at: String,
    pub revoked_at: Option<String>,
}

pub struct Station {
    pub id: i64,
    pub name: String,
    pub lon_x: f64,
    pub lat_y: f64,
    /// Metres above sea level, when the catalogue lists it.
    pub elevation_m: Option<f64>,
    pub dly_first_date: Option<String>,
    pub dly_last_date: Option<String>,
}

fn has_column(conn: &Connection, table: &str, column: &str) -> Result<bool> {
    conn.prepare("SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2")?
        .exists(params![table, column])
}

impl Database {
    /// Initialize a new database connection
    ///
    /// # Arguments
    /// * `db_path` - Path to the database file
    ///
    /// # Returns
    /// * `Result<Self>` - Database instance or error
    pub fn new<P: AsRef<Path>>(db_path: P) -> Result<Self> {
        let conn = Connection::open(db_path)?;
        Ok(Database {
            conn: Mutex::new(conn),
        })
    }

    /// Create a new in-memory database (useful for testing)
    #[allow(dead_code)]
    pub fn new_in_memory() -> Result<Self> {
        let conn = Connection::open_in_memory()?;
        Ok(Database {
            conn: Mutex::new(conn),
        })
    }

    /// Initialize the database schema
    /// Creates tables for weather stations and climate data
    pub fn initialize_schema(&self) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "CREATE TABLE IF NOT EXISTS stations (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                lon_x REAL NOT NULL,
                lat_y REAL NOT NULL,
                dly_first_date TEXT,
                dly_last_date TEXT,
                elevation_m REAL
            )",
            [],
        )?;

        // Databases created before the elevation filter lack this column. The next
        // `--update-db` fills it in.
        if !has_column(&conn, "stations", "elevation_m")? {
            conn.execute("ALTER TABLE stations ADD COLUMN elevation_m REAL", [])?;
        }

        conn.execute(
            "CREATE TABLE IF NOT EXISTS data (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                station_id INTEGER NOT NULL,
                year INTEGER NOT NULL,
                switch_to_summer TEXT,
                switch_to_winter TEXT,
                outliers TEXT,
                FOREIGN KEY (station_id) REFERENCES stations(id)
            )",
            [],
        )?;

        // Databases created before outlier reporting lack the `outliers` column.
        if !has_column(&conn, "data", "outliers")? {
            conn.execute("ALTER TABLE data ADD COLUMN outliers TEXT", [])?;
        }

        // Per-year results computed from the downloaded daily observations. These are
        // the source for the aggregate row in `data`, and let us re-fetch just one
        // year instead of the whole analysis window.
        conn.execute(
            "CREATE TABLE IF NOT EXISTS yearly_data (
                station_id INTEGER NOT NULL,
                year INTEGER NOT NULL,
                switch_to_summer TEXT,
                switch_to_winter TEXT,
                PRIMARY KEY (station_id, year),
                FOREIGN KEY (station_id) REFERENCES stations(id)
            )",
            [],
        )?;

        // Public client tokens. Only the SHA-256 hash of a token is stored;
        // revoked rows are kept so the audit trail survives.
        conn.execute(
            "CREATE TABLE IF NOT EXISTS client_tokens (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL UNIQUE,
                token_hash TEXT NOT NULL UNIQUE,
                rate_limit_per_minute INTEGER NOT NULL,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                revoked_at TEXT
            )",
            [],
        )?;

        // Which station-years have already been downloaded, and when.
        conn.execute(
            "CREATE TABLE IF NOT EXISTS year_fetches (
                station_id INTEGER NOT NULL,
                year INTEGER NOT NULL,
                fetched_at TEXT NOT NULL,
                PRIMARY KEY (station_id, year),
                FOREIGN KEY (station_id) REFERENCES stations(id)
            )",
            [],
        )?;

        // Earlier versions inserted a fresh `data` row on every update run, so existing
        // databases can hold duplicates. Collapse them before enforcing one row per
        // station and year (needed for the upsert used by the update flow).
        conn.execute(
            "DELETE FROM data WHERE id NOT IN (SELECT MAX(id) FROM data GROUP BY station_id, year)",
            [],
        )?;
        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_data_station_year ON data(station_id, year)",
            [],
        )?;

        Ok(())
    }

    /// Insert a new station into the database
    ///
    /// # Arguments
    /// * `id` - Station ID
    /// * `name` - Station name
    /// * `lon_x` - Longitude
    /// * `lat_y` - Latitude
    /// * `dly_first_date` - First date of daily weather recordings
    /// * `dly_last_date` - Last date of daily weather recordings
    /// * `elevation_m` - Metres above sea level
    ///
    /// # Returns
    /// * `Result<usize>` - Number of rows affected
    #[allow(clippy::too_many_arguments)]
    pub fn insert_station(
        &self,
        id: i64,
        name: &String,
        lon_x: f64,
        lat_y: f64,
        dly_first_date: Option<&str>,
        dly_last_date: Option<&str>,
        elevation_m: Option<f64>,
    ) -> Result<usize> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO stations (id, name, lon_x, lat_y, dly_first_date, dly_last_date, elevation_m) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![id, name, lon_x, lat_y, dly_first_date, dly_last_date, elevation_m],
        )
    }

    /// Insert climate data into the database
    ///
    /// # Arguments
    /// * `station_id` - Station ID
    /// * `year` - Year
    /// * `switch_to_summer` - Switch to summer tires date
    /// * `switch_to_winter` - Switch to winter tires date
    ///
    /// # Returns
    /// * `Result<i64>` - ID of the inserted data
    #[allow(dead_code)]
    pub fn insert_data(
        &self,
        station_id: i64,
        year: i64,
        switch_to_summer: Option<&str>,
        switch_to_winter: Option<&str>,
    ) -> Result<i64> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO data (station_id, year, switch_to_summer, switch_to_winter)
             VALUES (?1, ?2, ?3, ?4)",
            params![station_id, year, switch_to_summer, switch_to_winter],
        )?;
        Ok(conn.last_insert_rowid())
    }

    /// Insert or replace the aggregate climate data for a station and year
    ///
    /// # Returns
    /// * `Result<()>` - Ok if the row was inserted or updated
    pub fn upsert_data(
        &self,
        station_id: i64,
        year: i64,
        switch_to_summer: Option<&str>,
        switch_to_winter: Option<&str>,
        outliers: Option<&str>,
    ) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO data (station_id, year, switch_to_summer, switch_to_winter, outliers)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(station_id, year) DO UPDATE SET
                switch_to_summer = excluded.switch_to_summer,
                switch_to_winter = excluded.switch_to_winter,
                outliers = excluded.outliers",
            params![
                station_id,
                year,
                switch_to_summer,
                switch_to_winter,
                outliers
            ],
        )?;
        Ok(())
    }

    /// Insert or replace the computed climate summary for a station and year
    pub fn upsert_yearly_data(
        &self,
        station_id: i64,
        year: i64,
        switch_to_summer: Option<&str>,
        switch_to_winter: Option<&str>,
    ) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO yearly_data (station_id, year, switch_to_summer, switch_to_winter)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(station_id, year) DO UPDATE SET
                switch_to_summer = excluded.switch_to_summer,
                switch_to_winter = excluded.switch_to_winter",
            params![station_id, year, switch_to_summer, switch_to_winter],
        )?;
        Ok(())
    }

    /// Get per-year climate results for a station, newest year first
    ///
    /// # Arguments
    /// * `station_id` - Station ID
    /// * `since_year` - Only include years greater than or equal to this year
    pub fn get_yearly_data(&self, station_id: i64, since_year: i64) -> Result<Vec<YearlyData>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT station_id, year, switch_to_summer, switch_to_winter
             FROM yearly_data WHERE station_id = ?1 AND year >= ?2
             ORDER BY year DESC",
        )?;

        let rows = stmt.query_map(params![station_id, since_year], |row| {
            Ok(YearlyData {
                station_id: row.get(0)?,
                year: row.get(1)?,
                switch_to_summer: row.get(2)?,
                switch_to_winter: row.get(3)?,
            })
        })?;

        let mut result = Vec::new();
        for row in rows {
            result.push(row?);
        }
        Ok(result)
    }

    /// Forget that these `(station_id, year)` pairs were downloaded, so the next update
    /// requests them again.
    pub fn clear_year_fetches(&self, fetches: &[(i64, i64)]) -> Result<()> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        {
            let mut stmt =
                tx.prepare("DELETE FROM year_fetches WHERE station_id = ?1 AND year = ?2")?;
            for (station_id, year) in fetches {
                stmt.execute(params![station_id, year])?;
            }
        }
        tx.commit()
    }

    /// Record that a station-year was downloaded
    pub fn mark_year_fetched(&self, station_id: i64, year: i64, fetched_at: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO year_fetches (station_id, year, fetched_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(station_id, year) DO UPDATE SET fetched_at = excluded.fetched_at",
            params![station_id, year, fetched_at],
        )?;
        Ok(())
    }

    /// Get the years already downloaded for a station
    pub fn get_year_fetches(&self, station_id: i64) -> Result<Vec<YearFetch>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT year, fetched_at FROM year_fetches WHERE station_id = ?1 ORDER BY year",
        )?;

        let rows = stmt.query_map(params![station_id], |row| {
            Ok(YearFetch {
                year: row.get(0)?,
                fetched_at: row.get(1)?,
            })
        })?;

        let mut result = Vec::new();
        for row in rows {
            result.push(row?);
        }
        Ok(result)
    }

    /// Get a station by ID
    ///
    /// # Arguments
    /// * `station_id` - Station ID
    ///
    /// # Returns
    /// * `Result<Option<(i64, String, f64, f64)>>` - Station data (id, name, lon_x, lat_y) or None
    #[allow(dead_code)]
    pub fn get_station_by_id(&self, station_id: i64) -> Result<Option<(i64, String, f64, f64)>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT id, name, lon_x, lat_y FROM stations WHERE id = ?1")?;

        let mut rows = stmt.query(params![station_id])?;

        if let Some(row) = rows.next()? {
            let id: i64 = row.get(0)?;
            let name: String = row.get(1)?;
            let lon_x: f64 = row.get(2)?;
            let lat_y: f64 = row.get(3)?;
            Ok(Some((id, name, lon_x, lat_y)))
        } else {
            Ok(None)
        }
    }

    /// Query all stations
    ///
    /// # Returns
    /// * `Result<Vec<Station>>` - Vector of station data
    pub fn get_all_stations(&self) -> Result<Vec<Station>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, name, lon_x, lat_y, dly_first_date, dly_last_date, elevation_m FROM stations",
        )?;

        let stations = stmt.query_map([], |row| {
            Ok(Station {
                id: row.get(0)?,
                name: row.get(1)?,
                lon_x: row.get(2)?,
                lat_y: row.get(3)?,
                dly_first_date: row.get(4)?,
                dly_last_date: row.get(5)?,
                elevation_m: row.get(6)?,
            })
        })?;

        let mut result = Vec::new();
        for station in stations {
            result.push(station?);
        }
        Ok(result)
    }

    /// Get climate data by station ID
    ///
    /// # Arguments
    /// * `station_id` - Station ID
    ///
    /// # Returns
    /// * `Result<Vec<ClimateData>>` - Vector of climate data for the station
    #[allow(dead_code)]
    pub fn get_data_by_station(&self, station_id: i64) -> Result<Vec<ClimateData>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, station_id, year, switch_to_summer, switch_to_winter, outliers
             FROM data WHERE station_id = ?1
             ORDER BY year DESC, id DESC",
        )?;

        let data_entries = stmt.query_map(params![station_id], |row| {
            Ok(ClimateData {
                id: row.get(0)?,
                station_id: row.get(1)?,
                year: row.get(2)?,
                switch_to_summer: row.get(3)?,
                switch_to_winter: row.get(4)?,
                outliers: row.get(5)?,
            })
        })?;

        let mut result = Vec::new();
        for entry in data_entries {
            result.push(entry?);
        }
        Ok(result)
    }

    /// Get climate data by year
    ///
    /// # Arguments
    /// * `year` - Year
    ///
    /// # Returns
    /// * `Result<Vec<ClimateData>>` - Vector of climate data for the year
    #[allow(dead_code)]
    pub fn get_data_by_year(&self, year: i64) -> Result<Vec<ClimateData>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, station_id, year, switch_to_summer, switch_to_winter, outliers
             FROM data WHERE year = ?1",
        )?;

        let data_entries = stmt.query_map(params![year], |row| {
            Ok(ClimateData {
                id: row.get(0)?,
                station_id: row.get(1)?,
                year: row.get(2)?,
                switch_to_summer: row.get(3)?,
                switch_to_winter: row.get(4)?,
                outliers: row.get(5)?,
            })
        })?;

        let mut result = Vec::new();
        for entry in data_entries {
            result.push(entry?);
        }
        Ok(result)
    }

    /// Query all climate data
    ///
    /// # Returns
    /// * `Result<Vec<ClimateData>>` - Vector of all climate data entries
    #[allow(dead_code)]
    pub fn get_all_data(&self) -> Result<Vec<ClimateData>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, station_id, year, switch_to_summer, switch_to_winter, outliers FROM data",
        )?;

        let data_entries = stmt.query_map([], |row| {
            Ok(ClimateData {
                id: row.get(0)?,
                station_id: row.get(1)?,
                year: row.get(2)?,
                switch_to_summer: row.get(3)?,
                switch_to_winter: row.get(4)?,
                outliers: row.get(5)?,
            })
        })?;

        let mut result = Vec::new();
        for entry in data_entries {
            result.push(entry?);
        }
        Ok(result)
    }

    /// Delete a station and all its associated data
    ///
    /// # Arguments
    /// * `station_id` - Station ID
    ///
    /// # Returns
    /// * `Result<usize>` - Number of rows affected
    #[allow(dead_code)]
    pub fn delete_station(&self, station_id: i64) -> Result<usize> {
        let conn = self.conn.lock().unwrap();
        // First delete associated data
        conn.execute(
            "DELETE FROM data WHERE station_id = ?1",
            params![station_id],
        )?;
        // Then delete the station
        conn.execute("DELETE FROM stations WHERE id = ?1", params![station_id])
    }

    /// Insert a new public client token row and return its id
    pub fn create_client_token(
        &self,
        name: &str,
        token_hash: &str,
        rate_limit_per_minute: i64,
    ) -> Result<i64> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO client_tokens (name, token_hash, rate_limit_per_minute)
             VALUES (?1, ?2, ?3)",
            params![name, token_hash, rate_limit_per_minute],
        )?;
        Ok(conn.last_insert_rowid())
    }

    /// Look up an active (non-revoked) client token by hash.
    /// Returns `(id, rate_limit_per_minute)` or `None`.
    pub fn find_active_client_token(&self, token_hash: &str) -> Result<Option<(i64, i64)>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, rate_limit_per_minute FROM client_tokens
             WHERE token_hash = ?1 AND revoked_at IS NULL",
        )?;
        let mut rows = stmt.query(params![token_hash])?;
        if let Some(row) = rows.next()? {
            Ok(Some((row.get(0)?, row.get(1)?)))
        } else {
            Ok(None)
        }
    }

    /// List client token metadata in id order. Never returns token hashes.
    pub fn list_client_tokens(&self) -> Result<Vec<ClientToken>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, name, rate_limit_per_minute, created_at, revoked_at
             FROM client_tokens ORDER BY id",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(ClientToken {
                id: row.get(0)?,
                name: row.get(1)?,
                rate_limit_per_minute: row.get(2)?,
                created_at: row.get(3)?,
                revoked_at: row.get(4)?,
            })
        })?;

        let mut result = Vec::new();
        for token in rows {
            result.push(token?);
        }
        Ok(result)
    }

    /// Revoke an active client token by name. Returns the number of rows updated
    /// (0 when the name does not exist or was already revoked).
    pub fn revoke_client_token(&self, name: &str) -> Result<usize> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE client_tokens SET revoked_at = datetime('now')
             WHERE name = ?1 AND revoked_at IS NULL",
            params![name],
        )
    }

    /// Execute a custom query
    ///
    /// # Arguments
    /// * `query` - SQL query string
    ///
    /// # Returns
    /// * `Result<usize>` - Number of rows affected
    #[allow(dead_code)]
    pub fn execute_query(&self, query: &str) -> Result<usize> {
        let conn = self.conn.lock().unwrap();
        conn.execute(query, [])
    }

    /// Begin a transaction
    #[allow(dead_code)]
    pub fn begin_transaction(&self) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("BEGIN TRANSACTION", [])?;
        Ok(())
    }

    /// Commit a transaction
    #[allow(dead_code)]
    pub fn commit_transaction(&self) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("COMMIT", [])?;
        Ok(())
    }

    /// Rollback a transaction
    #[allow(dead_code)]
    pub fn rollback_transaction(&self) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("ROLLBACK", [])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_database_initialization() {
        let db = Database::new_in_memory().unwrap();
        db.initialize_schema().unwrap();
    }

    #[test]
    fn test_insert_and_query_station() {
        let db = Database::new_in_memory().unwrap();
        db.initialize_schema().unwrap();

        db.insert_station(
            4607,
            &"Test Station".to_string(),
            -79.4,
            43.7,
            Some("2020-01-01"),
            Some("2023-12-31"),
            Some(173.4),
        )
        .unwrap();

        let station = db.get_station_by_id(4607).unwrap();
        assert!(station.is_some());

        let (id, name, lon_x, lat_y) = station.unwrap();
        assert_eq!(id, 4607);
        assert_eq!(name, "Test Station");
        assert_eq!(lon_x, -79.4);
        assert_eq!(lat_y, 43.7);
    }

    #[test]
    fn test_insert_and_query_data() {
        let db = Database::new_in_memory().unwrap();
        db.initialize_schema().unwrap();

        db.insert_station(
            4607,
            &"Test Station".to_string(),
            -79.4,
            43.7,
            None,
            None,
            None,
        )
        .unwrap();
        let data_id = db
            .insert_data(4607, 2023, Some("2023-10-20"), Some("2023-11-05"))
            .unwrap();
        assert!(data_id > 0);

        let data = db.get_data_by_station(4607).unwrap();
        assert_eq!(data.len(), 1);
        assert_eq!(data[0].year, 2023);
        assert_eq!(data[0].switch_to_summer, Some("2023-10-20".to_string()));
    }

    #[test]
    fn test_get_all_stations() {
        let db = Database::new_in_memory().unwrap();
        db.initialize_schema().unwrap();

        db.insert_station(
            4607,
            &"Station 1".to_string(),
            -79.4,
            43.7,
            Some("2020-01-01"),
            Some("2023-12-31"),
            Some(173.4),
        )
        .unwrap();
        db.insert_station(
            5678,
            &"Station 2".to_string(),
            -80.0,
            44.0,
            None,
            None,
            None,
        )
        .unwrap();

        let stations = db.get_all_stations().unwrap();
        assert_eq!(stations.len(), 2);
    }

    #[test]
    fn test_delete_station() {
        let db = Database::new_in_memory().unwrap();
        db.initialize_schema().unwrap();

        db.insert_station(
            4607,
            &"Test Station".to_string(),
            -79.4,
            43.7,
            None,
            None,
            None,
        )
        .unwrap();
        db.insert_data(4607, 2023, None, None).unwrap();

        db.delete_station(4607).unwrap();

        let station = db.get_station_by_id(4607).unwrap();
        assert!(station.is_none());

        let data = db.get_data_by_station(4607).unwrap();
        assert_eq!(data.len(), 0);
    }

    #[test]
    fn test_upsert_data_replaces_same_station_year() {
        let db = Database::new_in_memory().unwrap();
        db.initialize_schema().unwrap();
        db.insert_station(1, &"Station 1".to_string(), -79.4, 43.7, None, None, None)
            .unwrap();

        db.upsert_data(1, 2026, Some("2023-04-10"), Some("2023-11-01"), None)
            .unwrap();
        db.upsert_data(
            1,
            2026,
            Some("2023-04-12"),
            Some("2023-11-03"),
            Some(r#"[{"season":"summer","year":2021,"date":"2021-05-29","deviation_days":26}]"#),
        )
        .unwrap();

        let data = db.get_data_by_station(1).unwrap();
        assert_eq!(data.len(), 1);
        assert_eq!(data[0].switch_to_summer.as_deref(), Some("2023-04-12"));
        assert_eq!(data[0].switch_to_winter.as_deref(), Some("2023-11-03"));
        assert_eq!(
            data[0].outliers.as_deref(),
            Some(r#"[{"season":"summer","year":2021,"date":"2021-05-29","deviation_days":26}]"#)
        );
    }

    #[test]
    fn test_yearly_data_upsert_and_filter_by_year() {
        let db = Database::new_in_memory().unwrap();
        db.initialize_schema().unwrap();
        db.insert_station(1, &"Station 1".to_string(), -79.4, 43.7, None, None, None)
            .unwrap();

        db.upsert_yearly_data(1, 2021, Some("2021-04-10"), Some("2021-11-01"))
            .unwrap();
        db.upsert_yearly_data(1, 2025, Some("2025-04-11"), None)
            .unwrap();
        // Re-fetching the same year replaces the row instead of appending.
        db.upsert_yearly_data(1, 2025, Some("2025-04-12"), Some("2025-11-05"))
            .unwrap();

        let all = db.get_yearly_data(1, 2000).unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].year, 2025);
        assert_eq!(all[0].switch_to_summer.as_deref(), Some("2025-04-12"));
        assert_eq!(all[0].switch_to_winter.as_deref(), Some("2025-11-05"));

        let recent = db.get_yearly_data(1, 2022).unwrap();
        assert_eq!(recent.len(), 1);
        assert_eq!(recent[0].year, 2025);
    }

    #[test]
    fn test_year_fetches_roundtrip_and_update() {
        let db = Database::new_in_memory().unwrap();
        db.initialize_schema().unwrap();
        db.insert_station(1, &"Station 1".to_string(), -79.4, 43.7, None, None, None)
            .unwrap();

        assert!(db.get_year_fetches(1).unwrap().is_empty());

        db.mark_year_fetched(1, 2025, "2025-12-20").unwrap();
        db.mark_year_fetched(1, 2026, "2026-12-17").unwrap();
        db.mark_year_fetched(1, 2026, "2026-12-18").unwrap();

        let fetches = db.get_year_fetches(1).unwrap();
        assert_eq!(
            fetches,
            vec![
                YearFetch {
                    year: 2025,
                    fetched_at: "2025-12-20".to_string()
                },
                YearFetch {
                    year: 2026,
                    fetched_at: "2026-12-18".to_string()
                },
            ]
        );
    }

    #[test]
    fn test_initialize_schema_migrates_legacy_duplicate_data_rows() {
        // Simulate a database created by an earlier version: old `data` layout and
        // duplicate (station_id, year) rows from repeated --update-db runs.
        let db = Database::new_in_memory().unwrap();
        {
            let conn = db.conn.lock().unwrap();
            conn.execute(
                "CREATE TABLE data (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    station_id INTEGER NOT NULL,
                    year INTEGER NOT NULL,
                    first_sf TEXT,
                    last_sf TEXT,
                    switch_to_summer TEXT,
                    switch_to_winter TEXT
                )",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO data (station_id, year, switch_to_summer, switch_to_winter)
                 VALUES (1, 2025, '2023-04-01', '2023-11-01'),
                        (1, 2025, '2023-04-03', '2023-11-05'),
                        (2, 2025, NULL, NULL)",
                [],
            )
            .unwrap();
        }

        db.initialize_schema().unwrap();

        let dupes: i64 = db
            .conn
            .lock()
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM data WHERE station_id = 1 AND year = 2025",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(dupes, 1);
        let kept: String = db
            .conn
            .lock()
            .unwrap()
            .query_row(
                "SELECT switch_to_summer FROM data WHERE station_id = 1 AND year = 2025",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(kept, "2023-04-03");

        // The upsert now works on the migrated table, which also gains the new column.
        db.upsert_data(1, 2025, Some("2023-04-04"), Some("2023-11-06"), Some("[]"))
            .unwrap();
        let (updated, outliers): (String, Option<String>) = db
            .conn
            .lock()
            .unwrap()
            .query_row(
                "SELECT switch_to_summer, outliers FROM data WHERE station_id = 1 AND year = 2025",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(updated, "2023-04-04");
        assert_eq!(outliers.as_deref(), Some("[]"));
    }

    #[test]
    fn test_client_tokens_create_lookup_list_revoke() {
        let db = Database::new_in_memory().unwrap();
        db.initialize_schema().unwrap();

        let id = db.create_client_token("web", "hash-web", 30).unwrap();
        assert!(id > 0);

        // Active lookup returns the limit, stored hash never exposes plaintext.
        assert_eq!(
            db.find_active_client_token("hash-web").unwrap(),
            Some((id, 30))
        );
        assert_eq!(db.find_active_client_token("hash-other").unwrap(), None);

        let tokens = db.list_client_tokens().unwrap();
        assert_eq!(tokens.len(), 1);
        assert_eq!(tokens[0].name, "web");
        assert_eq!(tokens[0].rate_limit_per_minute, 30);
        assert_eq!(tokens[0].revoked_at, None);

        // Names are unique so revocation by name is unambiguous.
        assert!(db.create_client_token("web", "hash-web-2", 10).is_err());

        assert_eq!(db.revoke_client_token("web").unwrap(), 1);
        assert_eq!(db.revoke_client_token("web").unwrap(), 0);
        assert_eq!(db.revoke_client_token("missing").unwrap(), 0);

        // Revoked tokens stop authenticating immediately but stay listed.
        assert_eq!(db.find_active_client_token("hash-web").unwrap(), None);
        let tokens = db.list_client_tokens().unwrap();
        assert_eq!(tokens.len(), 1);
        assert!(tokens[0].revoked_at.is_some());
    }

    #[test]
    fn test_adds_station_elevation_to_existing_databases() {
        let db = Database::new_in_memory().unwrap();
        db.conn
            .lock()
            .unwrap()
            .execute_batch(
                "CREATE TABLE stations (id INTEGER PRIMARY KEY, name TEXT NOT NULL,
                    lon_x REAL NOT NULL, lat_y REAL NOT NULL,
                    dly_first_date TEXT, dly_last_date TEXT);
                 INSERT INTO stations VALUES (1, 'OLD', -79.4, 43.7, NULL, NULL);",
            )
            .unwrap();

        // Running it twice must not add the column again.
        db.initialize_schema().unwrap();
        db.initialize_schema().unwrap();
        assert_eq!(db.get_all_stations().unwrap()[0].elevation_m, None);

        db.insert_station(1, &"OLD".to_string(), -79.4, 43.7, None, None, Some(112.5))
            .unwrap();
        assert_eq!(db.get_all_stations().unwrap()[0].elevation_m, Some(112.5));
    }
}

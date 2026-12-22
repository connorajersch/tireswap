//! Local location search backed by the committed GeoNames index.
//!
//! Mirrors the browser search in `frontend/src/api/staticClient.ts`: postal codes
//! resolve to the towns in `backend/data/postal_towns.csv`, city names match with accent folding and population
//! ranking, and everything runs against `backend/data/locations.csv` with no
//! external geocoding service.

use crate::precompute::{LocationInput, PostalTowns};
use unicode_normalization::UnicodeNormalization;
use unicode_normalization::char::is_combining_mark;

/// Maximum number of city matches returned for one query.
pub const MAX_RESULTS: usize = 10;

const POSTAL_FIRST: &str = "ABCEGHJKLMNPRSTVXY";
const POSTAL_OTHER: &str = "ABCEGHJKLMNPRSTVWXYZ";

const PROVINCE_NAMES: &[(&str, &str)] = &[
    ("AB", "alberta"),
    ("BC", "british columbia"),
    ("MB", "manitoba"),
    ("NB", "new brunswick"),
    ("NL", "newfoundland and labrador"),
    ("NS", "nova scotia"),
    ("NT", "northwest territories"),
    ("NU", "nunavut"),
    ("ON", "ontario"),
    ("PE", "prince edward island"),
    ("QC", "quebec"),
    ("SK", "saskatchewan"),
    ("YT", "yukon"),
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SearchError {
    InvalidQuery(String),
    NoResults,
}

/// Outcome of a successful search: the query form used for matching plus matches.
#[derive(Debug, Clone, PartialEq)]
pub struct SearchOutcome {
    pub normalized_query: String,
    pub results: Vec<LocationInput>,
}

/// Lowercase, collapse whitespace, and strip combining marks (accents).
pub fn normalize_text(value: &str) -> String {
    let folded: String = value
        .nfd()
        .filter(|c| !is_combining_mark(*c))
        .collect::<String>()
        .to_lowercase();
    folded.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn is_postal_letter(letter: char, is_first: bool) -> bool {
    if !letter.is_ascii_uppercase() {
        return false;
    }
    if is_first {
        POSTAL_FIRST.contains(letter)
    } else {
        POSTAL_OTHER.contains(letter)
    }
}

/// Uppercase a postal code without spaces: a full code, or at least its first three
/// characters. None for anything else.
pub fn normalize_postal(raw: &str) -> Option<String> {
    let compact: String = raw
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .map(|c| c.to_ascii_uppercase())
        .collect();
    let valid = (3..=6).contains(&compact.chars().count())
        && compact.chars().enumerate().all(|(i, c)| {
            if i % 2 == 1 {
                c.is_ascii_digit()
            } else {
                is_postal_letter(c, i == 0)
            }
        });
    valid.then_some(compact)
}

/// Location ids for a normalized postal code, best match first.
///
/// A full rural code has its own entry. Otherwise every town in the postal area is an
/// option, limited to those the characters typed so far can still lead to.
fn postal_town_ids<'a>(postal_towns: &'a PostalTowns, code: &str) -> Vec<&'a String> {
    if let Some(ids) = postal_towns.get(code) {
        return ids.iter().collect();
    }
    let area: Vec<&String> = postal_towns
        .get(&code[..3])
        .map(|ids| ids.iter().collect())
        .unwrap_or_default();
    let reachable: Vec<&String> = postal_towns
        .range(code.to_string()..)
        .take_while(|(key, _)| key.starts_with(code))
        .flat_map(|(_, ids)| ids)
        .collect();
    let narrowed: Vec<&String> = area
        .iter()
        .copied()
        .filter(|id| reachable.contains(id))
        .collect();
    if narrowed.is_empty() { area } else { narrowed }
}

fn province_code(value: &str) -> Option<&'static str> {
    let normalized = normalize_text(value);
    let upper = normalized.to_uppercase();
    if upper.len() == 2
        && let Some((code, _)) = PROVINCE_NAMES.iter().find(|(code, _)| *code == upper)
    {
        return Some(code);
    }
    PROVINCE_NAMES
        .iter()
        .find(|(_, name)| *name == normalized)
        .map(|(code, _)| *code)
}

/// Split "Toronto, ON", "Toronto ON" or "Toronto" into a name and optional province.
fn parse_city_query(raw: &str) -> (String, Option<&'static str>) {
    let parts: Vec<&str> = raw
        .split(',')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .collect();
    let mut name = normalize_text(parts.first().copied().unwrap_or(""));
    let mut province = if parts.len() > 1 {
        province_code(&parts[1..].join(" "))
    } else {
        None
    };
    if province.is_none() {
        let tokens: Vec<&str> = name.split(' ').collect();
        if tokens.len() > 1
            && let Some(code) = province_code(tokens[tokens.len() - 1])
        {
            province = Some(code);
            name = tokens[..tokens.len() - 1].join(" ");
        }
    }
    (name, province)
}

/// Rank a city name against the query; lower is better, None means no match.
fn rank_city(city_name: &str, query: &str) -> Option<u8> {
    let name = normalize_text(city_name);
    if name == query {
        return Some(0);
    }
    if name.starts_with(query) {
        return Some(1);
    }
    if name
        .split(|c: char| c.is_whitespace() || matches!(c, '-' | '(' | ')' | '/'))
        .any(|word| word.starts_with(query))
    {
        return Some(2);
    }
    if name.contains(query) {
        return Some(3);
    }
    None
}

/// Search the GeoNames index for a city name or Canadian postal code.
pub fn search(
    locations: &[LocationInput],
    postal_towns: &PostalTowns,
    query: &str,
) -> Result<SearchOutcome, SearchError> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err(SearchError::InvalidQuery(
            "query must not be empty".to_string(),
        ));
    }

    if let Some(code) = normalize_postal(trimmed) {
        let results: Vec<LocationInput> = postal_town_ids(postal_towns, &code)
            .into_iter()
            .filter_map(|id| locations.iter().find(|loc| loc.id == *id))
            .take(MAX_RESULTS)
            .cloned()
            .collect();
        if results.is_empty() {
            return Err(SearchError::NoResults);
        }
        return Ok(SearchOutcome {
            normalized_query: code,
            results,
        });
    }

    let (name, province) = parse_city_query(trimmed);
    if name.is_empty() {
        return Err(SearchError::InvalidQuery(
            "query must not be empty".to_string(),
        ));
    }

    let mut matches: Vec<(&LocationInput, u8)> = locations
        .iter()
        .filter(|loc| {
            loc.postal_code.trim().is_empty()
                && province.is_none_or(|code| loc.province.eq_ignore_ascii_case(code))
        })
        .filter_map(|loc| rank_city(&loc.city, &name).map(|rank| (loc, rank)))
        .collect();

    matches.sort_by(|(a, rank_a), (b, rank_b)| {
        rank_a
            .cmp(rank_b)
            .then_with(|| b.population.cmp(&a.population))
            .then_with(|| a.city.to_lowercase().cmp(&b.city.to_lowercase()))
            .then_with(|| a.id.cmp(&b.id))
    });
    matches.truncate(MAX_RESULTS);

    if matches.is_empty() {
        return Err(SearchError::NoResults);
    }

    Ok(SearchOutcome {
        normalized_query: name,
        results: matches.into_iter().map(|(loc, _)| loc.clone()).collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::precompute::{parse_locations, parse_postal_towns};

    const SAMPLE_CSV: &str = "id,city,province,postal_code,lat,lon,population\n\
        c-6167865,Toronto,ON,,43.65333,-79.38389,2794356\n\
        c-6077243,Montréal,QC,,45.50884,-73.58781,1762949\n\
        c-6049429,Victoria,BC,,48.42843,-123.36564,289625\n\
        c-6182962,Windsor,ON,,42.30008,-83.01654,229660\n\
        c-1,Wildwood,ON,,43.0,-81.0,100\n\
        c-5949531,Essex,ON,,42.17509,-82.82483,8233\n\
        c-5896959,Belle River,ON,,42.29278,-82.71417,0\n\
        f-m5v,Downtown Toronto,ON,M5V,43.6404,-79.3995,0\n";

    const SAMPLE_POSTAL: &str = "postal_code,location_ids\n\
        M5V,c-6167865\n\
        N0R,c-5949531 c-5896959\n\
        N0R0A3,c-5896959\n\
        N0R1J0,c-5949531\n";

    fn sample() -> Vec<LocationInput> {
        parse_locations(SAMPLE_CSV).unwrap()
    }

    fn search(locations: &[LocationInput], query: &str) -> Result<SearchOutcome, SearchError> {
        let postal_towns = parse_postal_towns(SAMPLE_POSTAL, locations).unwrap();
        super::search(locations, &postal_towns, query)
    }

    #[test]
    fn normalizes_postal_codes() {
        assert_eq!(normalize_postal("M5V 2T6").as_deref(), Some("M5V2T6"));
        assert_eq!(normalize_postal("h2b").as_deref(), Some("H2B"));
        assert_eq!(normalize_postal("n0r 1").as_deref(), Some("N0R1"));
        assert_eq!(normalize_postal("D2A"), None); // D is not a valid first letter
        assert_eq!(normalize_postal("M5"), None);
        assert_eq!(normalize_postal("M5V 2T6 1"), None);
        assert_eq!(normalize_postal("Toronto"), None);
        assert_eq!(normalize_postal("Lévis"), None);
    }

    #[test]
    fn postal_codes_find_their_towns() {
        let locations = sample();
        let cities = |query: &str| -> Vec<String> {
            let outcome = search(&locations, query).unwrap();
            outcome.results.into_iter().map(|loc| loc.city).collect()
        };

        assert_eq!(cities("N0R 0A3"), ["Belle River"]);
        assert_eq!(cities("n0r"), ["Essex", "Belle River"]);
        assert_eq!(cities("N0R 1"), ["Essex"]);
        // A code without an entry of its own offers the whole area.
        assert_eq!(cities("N0R 9Z9"), ["Essex", "Belle River"]);
        assert_eq!(cities("M5V 2T6"), ["Toronto"]);
    }

    #[test]
    fn folds_accents_and_whitespace() {
        assert_eq!(normalize_text("  Montréal  "), "montreal");
        assert_eq!(normalize_text("La Crête"), "la crete");
        assert_eq!(normalize_text("Saint-Léonard"), "saint-leonard");
    }

    #[test]
    fn parses_city_and_province_forms() {
        assert_eq!(parse_city_query("Toronto"), ("toronto".to_string(), None));
        assert_eq!(
            parse_city_query("Toronto, ON"),
            ("toronto".to_string(), Some("ON"))
        );
        assert_eq!(
            parse_city_query("Montréal, Quebec"),
            ("montreal".to_string(), Some("QC"))
        );
        assert_eq!(
            parse_city_query("Toronto ON"),
            ("toronto".to_string(), Some("ON"))
        );
    }

    #[test]
    fn ranks_city_matches() {
        assert_eq!(rank_city("Toronto", "toronto"), Some(0));
        assert_eq!(rank_city("Toronto", "tor"), Some(1));
        assert_eq!(rank_city("Downtown Toronto", "toronto"), Some(2));
        assert_eq!(rank_city("Windsor", "sor"), Some(3));
        assert_eq!(rank_city("Windsor", "zzz"), None);
    }

    #[test]
    fn searches_cities_by_name_prefix_and_province() {
        let locations = sample();

        let toronto = search(&locations, "Toronto").unwrap();
        assert_eq!(toronto.normalized_query, "toronto");
        assert_eq!(toronto.results[0].id, "c-6167865");

        let wild = search(&locations, "Wil").unwrap();
        assert_eq!(wild.results.len(), 1);
        assert_eq!(wild.results[0].id, "c-1");
        let wind = search(&locations, "Wind").unwrap();
        assert_eq!(wind.results[0].id, "c-6182962");

        // Accent-insensitive, and province filters candidates.
        let montreal = search(&locations, "Montreal").unwrap();
        assert_eq!(montreal.results[0].city, "Montréal");
        let montreal_qc = search(&locations, "Montreal, QC").unwrap();
        assert_eq!(montreal_qc.normalized_query, "montreal");
        assert_eq!(montreal_qc.results[0].id, "c-6077243");
        assert!(matches!(
            search(&locations, "Toronto, BC"),
            Err(SearchError::NoResults)
        ));
    }

    #[test]
    fn searches_postal_codes_and_reports_errors() {
        let locations = sample();

        let postal = search(&locations, "m5v 2t6").unwrap();
        assert_eq!(postal.normalized_query, "M5V2T6");
        assert_eq!(postal.results.len(), 1);
        assert_eq!(postal.results[0].id, "c-6167865");

        assert!(matches!(
            search(&locations, "M9W"),
            Err(SearchError::NoResults)
        ));
        assert!(matches!(
            search(&locations, "Atlantis"),
            Err(SearchError::NoResults)
        ));
        assert!(matches!(
            search(&locations, "   "),
            Err(SearchError::InvalidQuery(_))
        ));
        assert!(matches!(
            search(&locations, ","),
            Err(SearchError::InvalidQuery(_))
        ));
    }
}

//! Local location search backed by the committed GeoNames index.
//!
//! Mirrors the browser search in `frontend/src/api/staticClient.ts`: postal codes
//! resolve to their FSA, city names match with accent folding and population
//! ranking, and everything runs against `backend/data/locations.csv` with no
//! external geocoding service.

use crate::precompute::LocationInput;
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

/// Normalize a FSA (3 chars) or full Canadian postal code (6 chars) to its FSA.
pub fn normalize_postal_fsa(raw: &str) -> Option<String> {
    let compact: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_uppercase())
        .collect();
    if compact.len() != 3 && compact.len() != 6 {
        return None;
    }
    let chars: Vec<char> = compact.chars().collect();
    if !is_postal_letter(chars[0], true)
        || !chars[1].is_ascii_digit()
        || !is_postal_letter(chars[2], false)
    {
        return None;
    }
    if compact.len() == 6
        && (!chars[3].is_ascii_digit()
            || !is_postal_letter(chars[4], false)
            || !chars[5].is_ascii_digit())
    {
        return None;
    }
    Some(compact[..3].to_string())
}

fn province_code(value: &str) -> Option<&'static str> {
    let normalized = normalize_text(value);
    let upper = normalized.to_uppercase();
    if upper.len() == 2 {
        if let Some((code, _)) = PROVINCE_NAMES.iter().find(|(code, _)| *code == upper) {
            return Some(code);
        }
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
        if tokens.len() > 1 {
            if let Some(code) = province_code(tokens[tokens.len() - 1]) {
                province = Some(code);
                name = tokens[..tokens.len() - 1].join(" ");
            }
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
pub fn search(locations: &[LocationInput], query: &str) -> Result<SearchOutcome, SearchError> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err(SearchError::InvalidQuery(
            "query must not be empty".to_string(),
        ));
    }

    if let Some(fsa) = normalize_postal_fsa(trimmed) {
        let match_entry = locations
            .iter()
            .find(|loc| loc.postal_code.trim().eq_ignore_ascii_case(&fsa));
        return match match_entry {
            Some(loc) => Ok(SearchOutcome {
                normalized_query: fsa,
                results: vec![loc.clone()],
            }),
            None => Err(SearchError::NoResults),
        };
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
    use crate::precompute::parse_locations;

    const SAMPLE_CSV: &str = "id,city,province,postal_code,lat,lon,population\n\
        c-6167865,Toronto,ON,,43.65333,-79.38389,2794356\n\
        c-6077243,Montréal,QC,,45.50884,-73.58781,1762949\n\
        c-6049429,Victoria,BC,,48.42843,-123.36564,289625\n\
        c-6182962,Windsor,ON,,42.30008,-83.01654,229660\n\
        c-1,Wildwood,ON,,43.0,-81.0,100\n\
        f-m5v,Downtown Toronto,ON,M5V,43.6404,-79.3995,0\n";

    fn sample() -> Vec<LocationInput> {
        parse_locations(SAMPLE_CSV).unwrap()
    }

    #[test]
    fn normalizes_postal_codes_to_fsa() {
        assert_eq!(normalize_postal_fsa("M5V 2T6").as_deref(), Some("M5V"));
        assert_eq!(normalize_postal_fsa("h2b").as_deref(), Some("H2B"));
        assert_eq!(normalize_postal_fsa("m5v2t6").as_deref(), Some("M5V"));
        assert_eq!(normalize_postal_fsa("D2A"), None); // D is not a valid FSA first letter
        assert_eq!(normalize_postal_fsa("M5V 2T"), None);
        assert_eq!(normalize_postal_fsa("Toronto"), None);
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
        assert_eq!(postal.normalized_query, "M5V");
        assert_eq!(postal.results.len(), 1);
        assert_eq!(postal.results[0].id, "f-m5v");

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

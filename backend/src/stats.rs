//! Robust aggregation of per-year tire swap dates.
//!
//! A station's yearly switch dates are averaged across the analysis window, but a
//! single unusual year (for example one cold day in late spring that pushes that
//! year's switch date weeks later) should not move the recommendation. Years whose
//! date is more than [`OUTLIER_BAND_DAYS`] calendar days from the station median are
//! excluded from the average and reported so the API can disclose them.

use chrono::{Datelike, NaiveDate};
use serde::{Deserialize, Serialize};

/// Years further than this many calendar days from the station median are outliers.
pub const OUTLIER_BAND_DAYS: i64 = 21;
/// At least this many yearly dates are needed before outliers can be identified.
pub const MIN_YEARS_FOR_OUTLIER_DETECTION: usize = 4;
/// Never reduce the average to fewer than this many years; if excluding outliers
/// would leave fewer, keep every year instead.
pub const MIN_KEPT_YEARS: usize = 3;

pub const SEASON_SUMMER: &str = "summer";
pub const SEASON_WINTER: &str = "winter";

const DAYS_BEFORE_MONTH: [u32; 12] = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];

/// One year's switch date for a station.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct YearlyDate {
    pub year: i64,
    pub date: NaiveDate,
}

/// A year that was excluded from the station average.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExcludedYear {
    pub year: i64,
    pub date: NaiveDate,
    /// Signed calendar-day difference from the station median (positive = later).
    pub deviation_days: i64,
}

/// Robust summary of one station's yearly dates for one season.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SeasonSummary {
    /// Average date of the kept years, rendered on the 2023 base year ("YYYY-MM-DD").
    pub typical_date: Option<NaiveDate>,
    pub excluded: Vec<ExcludedYear>,
}

/// Outlier record stored as JSON on the station's aggregate `data` row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredOutlier {
    pub season: String,
    pub year: i64,
    pub date: String,
    pub deviation_days: i64,
}

/// Day number on a non-leap calendar (Jan 1 = 1, Dec 31 = 365).
///
/// Using month/day instead of [`NaiveDate::ordinal`] keeps leap years from adding a
/// spurious day to dates after February.
pub fn calendar_day(date: NaiveDate) -> u32 {
    DAYS_BEFORE_MONTH[(date.month() - 1) as usize] + date.day()
}

/// Convert a non-leap day number back to a date on the 2023 base year.
pub fn date_from_calendar_day(day: u32) -> Option<NaiveDate> {
    NaiveDate::from_yo_opt(2023, day)
}

fn median(sorted: &[u32]) -> f64 {
    let n = sorted.len();
    if n % 2 == 1 {
        sorted[n / 2] as f64
    } else {
        (sorted[n / 2 - 1] as f64 + sorted[n / 2] as f64) / 2.0
    }
}

/// Summarize a station's yearly dates for one season.
///
/// With at least [`MIN_YEARS_FOR_OUTLIER_DETECTION`] years, any date more than
/// [`OUTLIER_BAND_DAYS`] from the median is excluded and reported, provided at least
/// [`MIN_KEPT_YEARS`] years remain. The typical date is the mean of the kept years.
pub fn summarize_season(years: &[YearlyDate]) -> SeasonSummary {
    if years.is_empty() {
        return SeasonSummary {
            typical_date: None,
            excluded: Vec::new(),
        };
    }

    let mut points: Vec<(u32, &YearlyDate)> = years
        .iter()
        .map(|year| (calendar_day(year.date), year))
        .collect();
    points.sort_by_key(|(day, _)| *day);
    let days: Vec<u32> = points.iter().map(|(day, _)| *day).collect();
    let median = median(&days);

    let mut excluded = Vec::new();
    let kept_days: Vec<u32> = if years.len() >= MIN_YEARS_FOR_OUTLIER_DETECTION {
        let (kept, flagged): (Vec<_>, Vec<_>) = points
            .iter()
            .partition(|(day, _)| (*day as f64 - median).abs() <= OUTLIER_BAND_DAYS as f64);

        if kept.len() >= MIN_KEPT_YEARS {
            excluded = flagged
                .iter()
                .map(|(day, year)| ExcludedYear {
                    year: year.year,
                    date: year.date,
                    deviation_days: (*day as f64 - median).round() as i64,
                })
                .collect();
            kept.iter().map(|(day, _)| *day).collect()
        } else {
            days.clone()
        }
    } else {
        days.clone()
    };

    excluded.sort_by_key(|year| (year.year, year.date));

    let average = kept_days.iter().map(|day| *day as f64).sum::<f64>() / kept_days.len() as f64;
    let typical_date = date_from_calendar_day(average.round() as u32);

    SeasonSummary {
        typical_date,
        excluded,
    }
}

/// Convert a season's excluded years into their stored JSON representation.
pub fn stored_outliers(season: &str, summary: &SeasonSummary) -> Vec<StoredOutlier> {
    summary
        .excluded
        .iter()
        .map(|year| StoredOutlier {
            season: season.to_string(),
            year: year.year,
            date: year.date.format("%Y-%m-%d").to_string(),
            deviation_days: year.deviation_days,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(y: i32, m: u32, day: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, day).unwrap()
    }

    fn yd(year: i64, m: u32, day: u32) -> YearlyDate {
        YearlyDate {
            year,
            date: d(year as i32, m, day),
        }
    }

    #[test]
    fn test_summarize_season_keeps_all_typical_years() {
        let years = vec![
            yd(2021, 4, 27),
            yd(2022, 4, 29),
            yd(2023, 5, 3),
            yd(2024, 4, 26),
            yd(2025, 4, 21),
            yd(2026, 5, 1),
        ];

        let summary = summarize_season(&years);
        assert!(summary.excluded.is_empty());
        // Mean of days 117, 119, 123, 117, 111, 121 = 118 -> 2023-04-28.
        assert_eq!(summary.typical_date, Some(d(2023, 4, 28)));
    }

    #[test]
    fn test_summarize_season_excludes_late_spring_outlier() {
        // Toronto Pearson 2021: one cold day on May 28 set that year's date to May 29,
        // 26 days after the station median.
        let years = vec![
            yd(2021, 5, 29),
            yd(2022, 4, 29),
            yd(2023, 5, 18),
            yd(2024, 4, 27),
            yd(2025, 4, 21),
            yd(2026, 5, 7),
        ];

        let summary = summarize_season(&years);
        assert_eq!(summary.typical_date, Some(d(2023, 5, 2)));
        assert_eq!(
            summary.excluded,
            vec![ExcludedYear {
                year: 2021,
                date: d(2021, 5, 29),
                deviation_days: 26,
            }]
        );
    }

    #[test]
    fn test_summarize_season_excludes_early_fall_outlier() {
        // An isolated early cold snap in the fall moves that year's winter switch earlier.
        let years = vec![
            yd(2021, 10, 30),
            yd(2022, 11, 2),
            yd(2023, 10, 28),
            yd(2024, 10, 29),
            yd(2025, 10, 8),
            yd(2026, 11, 3),
        ];

        let summary = summarize_season(&years);
        // Kept mean: days 301, 302, 303, 306, 307 -> 303.8 -> 2023-10-31.
        assert_eq!(summary.typical_date, Some(d(2023, 10, 31)));
        assert_eq!(summary.excluded.len(), 1);
        assert_eq!(summary.excluded[0].year, 2025);
        assert_eq!(summary.excluded[0].date, d(2025, 10, 8));
        assert_eq!(summary.excluded[0].deviation_days, -22);
    }

    #[test]
    fn test_summarize_season_needs_four_years_to_flag_outliers() {
        let years = vec![yd(2023, 4, 20), yd(2024, 4, 21), yd(2025, 6, 25)];

        let summary = summarize_season(&years);
        // Too few years to call anything an outlier: plain mean, nothing excluded.
        assert!(summary.excluded.is_empty());
        let avg = (calendar_day(d(2023, 4, 20))
            + calendar_day(d(2024, 4, 21))
            + calendar_day(d(2025, 6, 25)))
            / 3;
        assert_eq!(summary.typical_date, date_from_calendar_day(avg));
    }

    #[test]
    fn test_summarize_season_keeps_all_years_when_exclusion_would_leave_too_few() {
        let years = vec![
            yd(2021, 4, 1),
            yd(2022, 4, 2),
            yd(2023, 6, 1),
            yd(2024, 6, 2),
        ];

        let summary = summarize_season(&years);
        // Every year is far from the median, so none are excluded.
        assert!(summary.excluded.is_empty());
        assert!(summary.typical_date.is_some());
    }

    #[test]
    fn test_summarize_season_normalizes_leap_year_dates() {
        let years = vec![
            YearlyDate {
                year: 2024,
                date: d(2024, 4, 10),
            },
            YearlyDate {
                year: 2028,
                date: d(2028, 4, 10),
            },
        ];

        let summary = summarize_season(&years);
        assert_eq!(summary.typical_date, Some(d(2023, 4, 10)));
    }

    #[test]
    fn test_summarize_season_empty() {
        assert_eq!(
            summarize_season(&[]),
            SeasonSummary {
                typical_date: None,
                excluded: Vec::new(),
            }
        );
    }
}

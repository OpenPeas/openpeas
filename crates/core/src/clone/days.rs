//! What day it is for the clone (the current time, date, weekday and holidays): the
//! computer's local date, weekday, time of day and the holidays of today and the next week, one
//! line put before each conversation. The lunar holidays and the Winter Solstice come from a table (they move each
//! year); past its last year only the fixed and counted ones are said.

/// Days since 1970-01-01 of a civil date.
fn days_from(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// The civil date of days since 1970-01-01.
fn date_of(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// 0 = Sunday.
fn weekday(days: i64) -> i64 {
    (days + 4).rem_euclid(7)
}

/// The `n`th (1-based) `wd` of a month, as days.
fn nth(y: i64, m: i64, wd: i64, n: i64) -> i64 {
    let first = days_from(y, m, 1);
    first + (wd - weekday(first)).rem_euclid(7) + (n - 1) * 7
}

/// One holiday: (month, day, name).
type Holiday = (i64, i64, &'static str);

/// Holidays that move with the moon or the sun, by year.
const MOVING: &[(i64, &[Holiday])] = &[
    (
        2026,
        &[
            (2, 16, "Chinese New Year's Eve"),
            (2, 17, "Chinese New Year"),
            (3, 3, "the Lantern Festival"),
            (4, 5, "Qingming (Tomb-Sweeping Day)"),
            (6, 19, "the Dragon Boat Festival"),
            (8, 19, "Qixi (the Chinese Valentine's Day)"),
            (9, 25, "the Mid-Autumn Festival"),
            (10, 18, "the Double Ninth Festival"),
            (12, 22, "the Winter Solstice"),
        ],
    ),
    (
        2027,
        &[
            (2, 5, "Chinese New Year's Eve"),
            (2, 6, "Chinese New Year"),
            (2, 20, "the Lantern Festival"),
            (4, 5, "Qingming (Tomb-Sweeping Day)"),
            (6, 9, "the Dragon Boat Festival"),
            (8, 8, "Qixi (the Chinese Valentine's Day)"),
            (9, 15, "the Mid-Autumn Festival"),
            (10, 8, "the Double Ninth Festival"),
            (12, 22, "the Winter Solstice"),
        ],
    ),
    (
        2028,
        &[
            (1, 25, "Chinese New Year's Eve"),
            (1, 26, "Chinese New Year"),
            (2, 9, "the Lantern Festival"),
            (4, 4, "Qingming (Tomb-Sweeping Day)"),
            (5, 28, "the Dragon Boat Festival"),
            (8, 26, "Qixi (the Chinese Valentine's Day)"),
            (10, 3, "the Mid-Autumn Festival"),
            (10, 26, "the Double Ninth Festival"),
            (12, 21, "the Winter Solstice"),
        ],
    ),
];

/// Same date every year.
const FIXED: &[(i64, i64, &str)] = &[
    (1, 1, "New Year's Day"),
    (2, 14, "Valentine's Day"),
    (3, 8, "International Women's Day"),
    (4, 1, "April Fools' Day"),
    (5, 1, "International Workers' Day"),
    (5, 4, "Chinese Youth Day"),
    (6, 1, "Children's Day"),
    (7, 4, "Independence Day (US)"),
    (9, 10, "Teachers' Day (China)"),
    (10, 1, "China's National Day"),
    (10, 31, "Halloween"),
    (11, 11, "Singles' Day (11.11)"),
    (12, 12, "the 12.12 shopping day"),
    (12, 24, "Christmas Eve"),
    (12, 25, "Christmas Day"),
    (12, 31, "New Year's Eve"),
];

/// Every holiday of year `y`, as (days, name).
fn of_year(y: i64) -> Vec<(i64, &'static str)> {
    let mut v: Vec<(i64, &'static str)> = FIXED
        .iter()
        .map(|&(m, d, n)| (days_from(y, m, d), n))
        .collect();
    v.push((nth(y, 5, 0, 2), "Mother's Day"));
    v.push((nth(y, 6, 0, 3), "Father's Day"));
    let thanks = nth(y, 11, 4, 4);
    v.push((thanks, "Thanksgiving"));
    v.push((thanks + 1, "Black Friday"));
    if let Some((_, list)) = MOVING.iter().find(|(yy, _)| *yy == y) {
        v.extend(list.iter().map(|&(m, d, n)| (days_from(y, m, d), n)));
    }
    v
}

const WEEK: [&str; 7] = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
];
const MONTHS: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];

/// The line, in English for the model: "It is Friday 18 December 2026, 3:20 pm (the time on the
/// owner's computer). …"
pub fn now_line(now_ms: i64, tz_minutes: i32) -> String {
    let local = now_ms + i64::from(tz_minutes) * 60_000;
    let today = local.div_euclid(86_400_000);
    let mins = local.rem_euclid(86_400_000) / 60_000;
    let (y, m, d) = date_of(today);
    let (h, mi) = (mins / 60, mins % 60);
    let part = match h {
        0..=4 => "in the small hours",
        5..=7 => "early morning",
        8..=10 => "morning",
        11..=12 => "midday",
        13..=17 => "afternoon",
        18..=22 => "evening",
        _ => "late at night",
    };
    let (h12, ampm) = match h {
        0 => (12, "am"),
        1..=11 => (h, "am"),
        12 => (12, "pm"),
        _ => (h - 12, "pm"),
    };
    let mut s = format!(
        "It is {}, {d} {} {y}, {h12}:{mi:02} {ampm}, {part} (the time on the owner's computer; they may be in another time zone, so do not state the hour as certain). ",
        WEEK[weekday(today) as usize],
        MONTHS[(m - 1) as usize],
    );
    let mut near: Vec<(i64, &str)> = [y - 1, y, y + 1]
        .iter()
        .flat_map(|&yy| of_year(yy))
        .filter(|(day, _)| (0..=7).contains(&(day - today)))
        .collect();
    near.sort();
    let said: Vec<String> = near
        .iter()
        .map(|&(day, n)| match day - today {
            0 => format!("Today is {n}"),
            1 => format!("Tomorrow is {n}"),
            k => {
                let (_, mm, dd) = date_of(day);
                format!("{n} is on {dd} {} (in {k} days)", MONTHS[(mm - 1) as usize])
            }
        })
        .collect();
    if !said.is_empty() {
        s.push_str(&format!("{}. ", said.join("; ")));
    }
    s.push_str("Use this naturally in the chat (greetings, something to talk about), but not in every sentence.\n");
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(y: i64, m: i64, d: i64, h: i64, mi: i64) -> i64 {
        (days_from(y, m, d) * 1440 + h * 60 + mi) * 60_000
    }

    #[test]
    fn says_the_day_and_whats_near() {
        // 2026-12-18 15:20 in Beijing.
        let s = now_line(at(2026, 12, 18, 7, 20), 480);
        assert!(
            s.starts_with("It is Friday, 18 December 2026, 3:20 pm, afternoon"),
            "{s}"
        );
        assert!(
            s.contains("the Winter Solstice is on 22 December (in 4 days)"),
            "{s}"
        );
        assert!(
            s.contains("Christmas Eve is on 24 December (in 6 days)"),
            "{s}"
        );
        assert!(
            s.contains("Christmas Day is on 25 December (in 7 days)"),
            "{s}"
        );
        assert!(!s.contains("12.12"), "{s}");
    }

    #[test]
    fn counted_and_across_the_year() {
        // Thanksgiving 2026 is 26 November; the day before.
        let s = now_line(at(2026, 11, 25, 12, 0), 0);
        assert!(s.contains("Wednesday"), "{s}");
        assert!(s.contains("Tomorrow is Thanksgiving"), "{s}");
        assert!(s.contains("Black Friday"), "{s}");
        // New Year's Eve 2026, Pacific time: tomorrow is New Year's Day 2027.
        let s = now_line(at(2027, 1, 1, 7, 0), -480);
        assert!(s.contains("31 December 2026"), "{s}");
        assert!(
            s.contains("Today is New Year's Eve") && s.contains("Tomorrow is New Year's Day"),
            "{s}"
        );
        assert_eq!(weekday(days_from(2026, 2, 17)), 2);
        // Midnight and noon read 12 am and 12 pm.
        assert!(now_line(at(2026, 5, 5, 0, 5), 0).contains("12:05 am"));
        assert!(now_line(at(2026, 5, 5, 12, 5), 0).contains("12:05 pm"));
    }
}

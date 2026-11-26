//! 解析历史记录的日期条件，并根据设备类型选择日期分桶规则。

/// Firmware profiles 1 and 2 expose descending calendar buckets; profile 3
/// exposes one physical stream whose records each carry their own date.
pub fn has_date_buckets(profile_id: u16) -> bool {
    matches!(profile_id, 1 | 2)
}

pub fn valid(value: &str) -> bool {
    if value.is_empty() {
        return true;
    }
    let bytes = value.as_bytes();
    if bytes.len() != 10
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes
            .iter()
            .enumerate()
            .any(|(i, b)| i != 4 && i != 7 && !b.is_ascii_digit())
    {
        return false;
    }
    let year = value[..4].parse::<u32>().unwrap_or(0);
    let month = value[5..7].parse::<usize>().unwrap_or(0);
    let day = value[8..].parse::<u32>().unwrap_or(0);
    if !(2024..=2099).contains(&year) || !(1..=12).contains(&month) {
        return false;
    }
    let lengths = [
        31,
        if year % 4 == 0 { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    day > 0 && day <= lengths[month - 1]
}

/// Unknown dates remain visible without a range, but cannot satisfy a date bound.
pub fn matches(date_yyyymmdd: u32, start: &str, end: &str) -> bool {
    if start.is_empty() && end.is_empty() {
        return true;
    }
    if date_yyyymmdd == 0 {
        return false;
    }
    let date = format!("{date_yyyymmdd:08}");
    (start.is_empty() || date.as_str() >= start.replace('-', "").as_str())
        && (end.is_empty() || date.as_str() <= end.replace('-', "").as_str())
}

/// Once below the lower bound, descending firmware directories cannot match again.
pub fn past_start(date_yyyymmdd: u32, start: &str) -> bool {
    !start.is_empty() && format!("{date_yyyymmdd:08}") < start.replace('-', "")
}

#[cfg(test)]
mod tests {
    use super::matches;

    #[test]
    fn open_start_range_excludes_older_days_and_includes_boundary() {
        assert!(!matches(20260823, "2026-08-24", ""));
        assert!(matches(20260824, "2026-08-24", ""));
        assert!(matches(20260825, "2026-08-24", ""));
    }

    #[test]
    fn end_and_closed_ranges_are_inclusive() {
        assert!(matches(20260824, "", "2026-08-24"));
        assert!(!matches(20260825, "", "2026-08-24"));
        assert!(matches(20260824, "2026-08-24", "2026-08-24"));
        assert!(!matches(20260823, "2026-08-24", "2026-08-24"));
    }

    #[test]
    fn preserves_unknown_date_filtering() {
        assert!(matches(0, "", ""));
        assert!(!matches(0, "", "2026-08-24"));
        assert!(!matches(0, "2026-08-24", ""));
    }
    #[test]
    fn validates_calendar_days_and_leap_years() {
        assert!(super::valid("2024-02-29"));
        assert!(super::valid("2026-04-30"));
        assert!(!super::valid("2026-02-29"));
        assert!(!super::valid("2026-04-31"));
        assert!(!super::valid("2026-00-01"));
        assert!(!super::valid("2026-01-00"));
    }

    #[test]
    fn only_calendar_profiles_can_skip_days_or_count_metadata() {
        assert!(super::has_date_buckets(1));
        assert!(super::has_date_buckets(2));
        assert!(!super::has_date_buckets(3));
        assert!(!super::past_start(20260824, "2026-08-24"));
        assert!(super::past_start(20260823, "2026-08-24"));
        assert!(!super::past_start(0, ""));
    }
}

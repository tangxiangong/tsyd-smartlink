//! 各设备型号的专用协议。
pub mod cpr;
pub mod infusion;
pub mod injection;
/// Device identity advertised by BLE or the temporary Wi-Fi hotspot.
pub fn profile_id_for_device_name(name: &str) -> u16 {
    let normalized = name.trim().to_ascii_uppercase();
    let identity = normalized.strip_suffix("-SETUP").unwrap_or(&normalized);
    if injection::matches_model(identity) {
        injection::PROFILE_ID
    } else if infusion::matches_model(identity) {
        infusion::PROFILE_ID
    } else {
        cpr::PROFILE_ID
    }
}
#[cfg(test)]
mod identity_tests {
    #[test]
    fn injection_names_match_frontend_model_boundaries() {
        for base in ["TS-1002A", "TS-1002B", "TS-1002C"] {
            for heated in ["", "H"] {
                for suffix in ["", "12345678"] {
                    for setup in ["", "-SETUP"] {
                        let name = format!("  {base}{heated}{suffix}{setup}  ");
                        assert_eq!(super::profile_id_for_device_name(&name.to_lowercase()), 3);
                    }
                }
            }
        }
        for invalid in [
            "TS-1002CHjunk",
            "TS-1002C123",
            "TS-1002AH123456789",
            "TS-1002D",
        ] {
            assert_eq!(super::profile_id_for_device_name(invalid), 1);
        }
        assert_eq!(super::profile_id_for_device_name("TS-3003E12345678"), 1);
        assert_eq!(
            super::profile_id_for_device_name("TS-1003AH12345678-SETUP"),
            2
        );
    }
}

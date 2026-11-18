//! 根据目标热点和虚拟适配器信息选择 Windows WLAN 接口。

/// Windows 会同时枚举 “Microsoft Wi-Fi Direct Virtual Adapter” 之类不能承载设备
/// 热点关联的虚拟 WLAN 接口。描述文本随系统和驱动本地化变化，因此它只作为兜底判据。
fn looks_virtual_wlan_adapter(description: &str) -> bool {
    let description = description.to_ascii_lowercase();
    description.contains("virtual") || description.contains("hosted network")
}

/// 选择承载设备热点的 WLAN 接口，返回 `interfaces` 中的下标。
///
/// `WlanEnumInterfaces` 不保证物理网卡排在前面，`dwIndex` 也不是接口选择依据；真正
/// 决定 `WlanConnect` 目标的是 `InterfaceGuid`。因此优先选择能看到目标 SSID 的接口，
/// 其次排除虚拟适配器，最后才退回枚举顺序。该判据与平台无关，独立于 WLAN 句柄以便
/// 在任意主机上验证。
pub(super) fn select_wlan_interface(
    descriptions: &[String],
    visible_ssids: &[Vec<String>],
    ssid: &str,
) -> Option<usize> {
    if let Some(index) = descriptions.iter().enumerate().position(|(index, _)| {
        visible_ssids
            .get(index)
            .is_some_and(|visible| visible.iter().any(|value| value == ssid))
    }) {
        return Some(index);
    }
    descriptions
        .iter()
        .position(|description| !looks_virtual_wlan_adapter(description))
        .or(if descriptions.is_empty() {
            None
        } else {
            Some(0)
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_adapter_selection_prefers_the_visible_target_over_enumeration_order() {
        let descriptions = vec![
            "Microsoft Wi-Fi Direct Virtual Adapter".to_string(),
            "Intel(R) Wi-Fi 6 AX200 160MHz".to_string(),
        ];

        // 枚举顺序把虚拟适配器放在前面：只按顺序取第一个就会选错接口。
        assert_eq!(
            select_wlan_interface(&descriptions, &[vec![], vec![]], "TS-3003E12345678-SETUP"),
            Some(1)
        );
        // 能扫描到目标热点是比描述文本更强的依据，即使它排在后面。
        assert_eq!(
            select_wlan_interface(
                &descriptions,
                &[vec![], vec!["TS-3003E12345678-SETUP".to_string()]],
                "TS-3003E12345678-SETUP"
            ),
            Some(1)
        );
    }

    #[test]
    fn windows_adapter_selection_skips_a_virtual_adapter_that_lists_the_target() {
        let descriptions = vec![
            "Microsoft Wi-Fi Direct Virtual Adapter".to_string(),
            "Intel(R) Wi-Fi 6 AX200 160MHz".to_string(),
        ];

        assert_eq!(
            select_wlan_interface(
                &descriptions,
                &[
                    vec!["Office WiFi".to_string()],
                    vec!["Office WiFi".to_string()]
                ],
                "Office WiFi"
            ),
            Some(0)
        );
        assert_eq!(
            select_wlan_interface(&descriptions, &[vec![], vec![]], "Other"),
            Some(1)
        );
        assert_eq!(select_wlan_interface(&[], &[], "Other"), None);
    }

    #[test]
    fn virtual_adapter_detection_is_case_insensitive() {
        assert!(looks_virtual_wlan_adapter(
            "Microsoft Wi-Fi Direct Virtual Adapter"
        ));
        assert!(looks_virtual_wlan_adapter(
            "Microsoft Hosted Network Virtual Adapter"
        ));
        assert!(!looks_virtual_wlan_adapter("Intel(R) Wi-Fi 6 AX200 160MHz"));
    }
}

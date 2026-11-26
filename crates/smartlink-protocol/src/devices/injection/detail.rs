//! 组合注射泵存储记录和详情帧中的给药参数，处理单位与品牌文本。

use serde::Serialize;

use crate::common::{ProtocolError, read_u32_le};

/// 注射泵 STORED_LOG 的 16 字节事件头后依次存放速度、待入量、累计量和剂量。
use super::archive::PAYLOAD_LEN as INJECTION_STORED_LOG_PAYLOAD_LEN;
/// 注射泵 STORED_LOG_DETAIL 存放注射器规格、压力、剂量单位、阶段和品牌。
const INJECTION_STORED_LOG_DETAIL_PAYLOAD_LEN: usize = 32;
const INJECTION_BRAND_CAPACITY: usize = INJECTION_STORED_LOG_DETAIL_PAYLOAD_LEN - 6;
/// 固件剂量单位表 `cst_cDoseUnit_List`，使用记录中的剂量单位索引。
const INJECTION_DOSE_UNITS: [&str; 55] = [
    "g/kg/min",
    "g/min",
    "g/kg/h",
    "g/kg/24h",
    "g/h",
    "g/24h",
    "ug/kg/min",
    "ug/min",
    "ug/kg/h",
    "ug/kg/24h",
    "ug/h",
    "ug/24h",
    "mg/kg/min",
    "mg/min",
    "mg/kg/h",
    "mg/kg/24h",
    "mg/h",
    "mg/24h",
    "ng/kg/min",
    "ng/min",
    "ng/kg/h",
    "ng/kg/24h",
    "ng/h",
    "ng/24h",
    "U/kg/min",
    "U/min",
    "U/kg/h",
    "U/kg/24h",
    "U/h",
    "U/24h",
    "kU/kg/min",
    "kU/min",
    "kU/kg/h",
    "kU/kg/24h",
    "kU/h",
    "kU/24h",
    "ml/h",
    "nmol/kg/min",
    "nmol/min",
    "nmol/kg/h",
    "nmol/kg/24h",
    "nmol/h",
    "nmol/24h",
    "mol/kg/min",
    "mol/min",
    "mol/kg/h",
    "mol/kg/24h",
    "mol/h",
    "mol/24h",
    "kmol/kg/min",
    "kmol/min",
    "kmol/kg/h",
    "kmol/kg/24h",
    "kmol/h",
    "kmol/24h",
];
const INJECTION_SYRINGE_SIZES_ML: [u8; 7] = [1, 2, 5, 10, 20, 30, 50];

/// 注射泵历史记录详情页所用的参数。
///
/// 剂量字段仅用于药物和体重模式，阶段字段仅用于编程模式。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InjectionLogDetail {
    /// 0.01 mL/h.
    pub rate: u32,
    /// 0.01 mL.
    pub vtbd: u32,
    /// 0.01 mL.
    pub total: u32,
    /// 0.01 of `dose_unit`.
    pub dose: u32,
    pub syringe_size: u8,
    pub pressure_level: u8,
    pub dose_unit: u8,
    pub stage: u8,
    pub stage_count: u8,
    brand: [u8; INJECTION_BRAND_CAPACITY],
    brand_len: u8,
}

impl InjectionLogDetail {
    /// `values` are rate, VTBD, total and dose; `fields` are syringe size,
    /// pressure level, dose unit, stage and stage count. Brand text beyond the
    /// wire capacity is cut at a character boundary.
    pub fn new(values: [u32; 4], fields: [u8; 5], brand: &str) -> Self {
        let mut len = brand.len().min(INJECTION_BRAND_CAPACITY);
        while !brand.is_char_boundary(len) {
            len -= 1;
        }
        let mut bytes = [0u8; INJECTION_BRAND_CAPACITY];
        bytes[..len].copy_from_slice(&brand.as_bytes()[..len]);
        let [rate, vtbd, total, dose] = values;
        let [syringe_size, pressure_level, dose_unit, stage, stage_count] = fields;
        Self {
            rate,
            vtbd,
            total,
            dose,
            syringe_size,
            pressure_level,
            dose_unit,
            stage,
            stage_count,
            brand: bytes,
            brand_len: len as u8,
        }
    }

    /// 将注射泵 STORED_LOG 的数值区与 STORED_LOG_DETAIL 合并。
    pub fn decode(stored_log: &[u8], detail: &[u8]) -> Result<Self, ProtocolError> {
        if stored_log.len() != INJECTION_STORED_LOG_PAYLOAD_LEN
            || detail.len() != INJECTION_STORED_LOG_DETAIL_PAYLOAD_LEN
            || usize::from(detail[5]) > INJECTION_BRAND_CAPACITY
        {
            return Err(ProtocolError::InvalidPayload);
        }
        let brand = std::str::from_utf8(&detail[6..6 + usize::from(detail[5])])
            .map_err(|_| ProtocolError::InvalidPayload)?;
        Ok(Self::new(
            [16, 20, 24, 28].map(|offset| read_u32_le(stored_log, offset)),
            [detail[0], detail[1], detail[2], detail[3], detail[4]],
            brand,
        ))
    }

    pub fn brand(&self) -> &str {
        std::str::from_utf8(&self.brand[..usize::from(self.brand_len)]).unwrap_or("")
    }

    pub fn syringe_size_ml(&self) -> Option<u8> {
        INJECTION_SYRINGE_SIZES_ML
            .get(usize::from(self.syringe_size))
            .copied()
    }

    /// Detail page conversion: `50 + level * 5` kPa, levels 0..=20.
    pub fn pressure_kpa(&self) -> Option<u16> {
        (self.pressure_level <= 20).then(|| 50 + u16::from(self.pressure_level) * 5)
    }

    /// Detail fields in the same order and wording as the desktop and mini
    /// program `injectionLogSummary`.
    pub fn summary(&self, mode: u16) -> String {
        let hundredths = |value: u32| format!("{}.{:02}", value / 100, value % 100);
        let mut parts = vec![
            format!("速度 {} mL/h", hundredths(self.rate)),
            format!("待入量 {} mL", hundredths(self.vtbd)),
            format!("已入量 {} mL", hundredths(self.total)),
        ];
        if matches!(mode, 3 | 4) {
            let unit = INJECTION_DOSE_UNITS
                .get(usize::from(self.dose_unit))
                .map_or(String::new(), |unit| format!(" {unit}"));
            parts.push(format!("剂量 {}{unit}", hundredths(self.dose)));
        }
        if let Some(kpa) = self.pressure_kpa() {
            parts.push(format!("压力等级 {kpa} kPa"));
        }
        let syringe = [
            self.brand().trim().to_string(),
            self.syringe_size_ml()
                .map_or(String::new(), |size| format!("{size} mL")),
        ]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
        if !syringe.is_empty() {
            parts.push(format!("注射器 {syringe}"));
        }
        if mode == 5 && (1..=12).contains(&self.stage_count) && self.stage < self.stage_count {
            parts.push(format!("阶段 {}/{}", self.stage + 1, self.stage_count));
        }
        parts.join("；")
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InjectionLogDetailDto {
    rate: u32,
    vtbd: u32,
    total: u32,
    dose: u32,
    syringe_size: u8,
    pressure_level: u8,
    dose_unit: u8,
    stage: u8,
    stage_count: u8,
    brand: String,
}

impl From<InjectionLogDetail> for InjectionLogDetailDto {
    fn from(detail: InjectionLogDetail) -> Self {
        Self {
            rate: detail.rate,
            vtbd: detail.vtbd,
            total: detail.total,
            dose: detail.dose,
            syringe_size: detail.syringe_size,
            pressure_level: detail.pressure_level,
            dose_unit: detail.dose_unit,
            stage: detail.stage,
            stage_count: detail.stage_count,
            brand: detail.brand().to_string(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::{INJECTION_PROFILE_ID, StoredLogPayload};

    #[test]
    fn injection_history_summary_includes_record_details() {
        let mut stored = [0u8; INJECTION_STORED_LOG_PAYLOAD_LEN];
        // Channel C, start injection, manual trigger, weight mode.
        stored[..12].copy_from_slice(&[192, 168, 0, 0, 0, 3, 3, 3, 1, 0, 4, 0]);
        for (offset, value) in [(16, 1234_u32), (20, 5000), (24, 120), (28, 99)] {
            stored[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
        }
        let mut detail = [0u8; INJECTION_STORED_LOG_DETAIL_PAYLOAD_LEN];
        detail[..6].copy_from_slice(&[6, 6, 12, 1, 12, 7]);
        detail[6..13].copy_from_slice("平安X".as_bytes());
        let mut log = StoredLogPayload::decode_for_profile(INJECTION_PROFILE_ID, &stored).unwrap();
        assert_eq!(
            log.summary_for_profile(INJECTION_PROFILE_ID),
            "开始输液；手动；体重模式"
        );
        log.injection = Some(InjectionLogDetail::decode(&stored, &detail).unwrap());
        assert_eq!(
            log.summary_for_profile(INJECTION_PROFILE_ID),
            "开始输液；手动；体重模式；速度 12.34 mL/h；待入量 50.00 mL；已入量 1.20 mL；\
             剂量 0.99 mg/kg/min；压力等级 80 kPa；注射器 平安X 50 mL"
        );
        // Stages only apply to program mode; dose only to drug and weight modes.
        let program = log.injection.unwrap().summary(5);
        assert!(program.ends_with("注射器 平安X 50 mL；阶段 2/12") && !program.contains("剂量"));
        detail[5] = 27;
        assert!(InjectionLogDetail::decode(&stored, &detail).is_err());
        detail[5] = 2;
        detail[6..8].copy_from_slice(&[0xE5, 0xB9]);
        assert!(InjectionLogDetail::decode(&stored, &detail).is_err());
        assert!(InjectionLogDetail::decode(&stored[..16], &[0; 32]).is_err());
        // Unknown size, pressure and unit are omitted rather than invented.
        let unknown = InjectionLogDetail::new([0; 4], [7, 21, 55, 0, 0], "").summary(3);
        assert_eq!(
            unknown,
            "速度 0.00 mL/h；待入量 0.00 mL；已入量 0.00 mL；剂量 0.00"
        );
        let long = InjectionLogDetail::new([0; 4], [0; 5], &"平".repeat(10));
        assert_eq!(long.brand(), "平".repeat(8));
    }
}

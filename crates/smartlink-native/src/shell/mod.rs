//! 桌面顶栏、导航与设备总览的原生界面。

mod desktop;
mod overview;

pub use desktop::{DesktopShell, SidebarDevice};
pub use overview::{OverviewDeviceRow, OverviewFrame, OverviewMethod};

use nsh_core::prelude::*;

use crate::ui::Tone;

/// 与 SmartLink 主题语义角色对应的状态颜色（保持对外 PropEnum 名称兼容）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PropEnum)]
pub enum ShellTone {
    #[default]
    Muted,
    Primary,
    Success,
    Warning,
    Destructive,
    Info,
}

impl From<ShellTone> for Tone {
    fn from(value: ShellTone) -> Self {
        match value {
            ShellTone::Muted => Self::Muted,
            ShellTone::Primary => Self::Primary,
            ShellTone::Success => Self::Success,
            ShellTone::Warning => Self::Warning,
            ShellTone::Destructive => Self::Destructive,
            ShellTone::Info => Self::Info,
        }
    }
}

impl ShellTone {
    pub(crate) fn color(self) -> AdaptiveColor {
        Tone::from(self).color()
    }
}

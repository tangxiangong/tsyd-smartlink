//! 将诊断日志关联到实际参与编译的 NSH 视图后端，并准备移动平台的运行环境。

use nsh_core::{
    platform::Os,
    prelude::{Points, os, px},
};
#[cfg(target_os = "linux")]
use nsh_platform_linux::AppView;
#[cfg(target_os = "macos")]
use nsh_platform_macos::AppView;
#[cfg(target_os = "windows")]
use nsh_platform_windows::AppView;
// iOS 宿主由 nsh 生成并链接 UIKit 后端；依赖在这里固定与桌面后端一致的版本。
#[cfg(target_os = "ios")]
use nsh_platform_ios as _;

pub(crate) fn control_target_size(desktop_size: f32) -> Points {
    px(match os() {
        Os::Ios => 44.0,
        Os::Android => 48.0,
        Os::MacOs => desktop_size.max(28.0),
        _ => desktop_size,
    })
}

pub(crate) fn view_type() -> &'static str {
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    return std::any::type_name::<AppView>();

    #[cfg(target_os = "ios")]
    return "nsh_platform_ios";

    #[cfg(target_os = "android")]
    return "nsh_platform_android";

    #[cfg(not(any(
        target_os = "linux",
        target_os = "macos",
        target_os = "windows",
        target_os = "ios",
        target_os = "android"
    )))]
    std::env::consts::OS
}

/// 在设备服务读写数据目录和系统凭据库之前调用。
pub(crate) fn prepare() -> Result<(), String> {
    #[cfg(target_os = "android")]
    return android::prepare();
    #[cfg(not(target_os = "android"))]
    Ok(())
}

#[cfg(target_os = "android")]
mod android {
    use nsh::jni::{
        JNIEnv,
        objects::{GlobalRef, JClass, JObject, JString},
    };
    use std::sync::OnceLock;

    static CONTEXT: OnceLock<Result<GlobalRef, String>> = OnceLock::new();

    #[unsafe(no_mangle)]
    pub extern "system" fn Java_com_tsydmed_smartlink_SmartLinkProvider_initialize(
        mut env: JNIEnv<'_>,
        _class: JClass<'_>,
        app: JObject<'_>,
        files: JString<'_>,
    ) {
        CONTEXT.get_or_init(|| {
            let vm = env.get_java_vm().map_err(|e| e.to_string())?;
            let context = env.new_global_ref(app).map_err(|e| e.to_string())?;
            let directory: String = env.get_string(&files).map_err(|e| e.to_string())?.into();
            // SAFETY: Android creates this provider before the NSH activity. The
            // VM and global reference live for the process, and OnceLock runs this once.
            unsafe {
                std::env::set_var("HOME", directory);
                ndk_context::initialize_android_context(
                    vm.get_java_vm_pointer().cast(),
                    context.as_obj().as_raw().cast(),
                );
            }
            Ok(context)
        });
    }

    pub(super) fn prepare() -> Result<(), String> {
        CONTEXT
            .get()
            .ok_or("Android 安装包缺少 SmartLink 初始化组件")?
            .as_ref()
            .map(|_| ())
            .map_err(Clone::clone)
    }
}

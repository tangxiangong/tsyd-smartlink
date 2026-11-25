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

#[cfg(target_os = "macos")]
pub(crate) fn show_macos_about(name: String, version: String, contact: String) {
    use dispatch2::DispatchQueue;
    use nsh_platform_macos::{
        objc2::{
            AnyThread, MainThreadMarker,
            runtime::{AnyObject, ProtocolObject},
        },
        objc2_app_kit::{
            NSAboutPanelOptionApplicationIcon, NSAboutPanelOptionApplicationName,
            NSAboutPanelOptionApplicationVersion, NSAboutPanelOptionCredits,
            NSAboutPanelOptionVersion, NSApplication, NSImage,
        },
        objc2_foundation::{NSAttributedString, NSData, NSMutableDictionary, NSString, ns_string},
    };

    const ABOUT_ICON: &[u8] = include_bytes!("../../../shared/assets/icon.png");

    DispatchQueue::main().exec_async(move || {
        let Some(main_thread) = MainThreadMarker::new() else {
            return;
        };
        let app = NSApplication::sharedApplication(main_thread);
        let name = NSString::from_str(&name);
        let version = NSString::from_str(&version);
        let contact = NSString::from_str(&contact);
        let blank = ns_string!("");
        let credits = NSAttributedString::from_nsstring(blank);
        let icon = NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(ABOUT_ICON));

        // SAFETY: Each AppKit option receives its documented Objective-C type.
        unsafe {
            let options = NSMutableDictionary::<NSString, AnyObject>::from_slices(
                &[
                    NSAboutPanelOptionApplicationName,
                    NSAboutPanelOptionApplicationVersion,
                    NSAboutPanelOptionVersion,
                    NSAboutPanelOptionCredits,
                    ns_string!("Copyright"),
                ],
                &[&name, &version, blank, &credits, &contact],
            );
            if let Some(icon) = icon {
                options.setObject_forKey(
                    &icon,
                    ProtocolObject::from_ref(NSAboutPanelOptionApplicationIcon),
                );
            }
            app.orderFrontStandardAboutPanelWithOptions(&options);
        }
    });
}

#[cfg(target_os = "windows")]
pub(crate) fn supports_window_mica() -> bool {
    use nsh_platform_windows::windows::{
        Win32::System::{
            LibraryLoader::{GetModuleHandleW, GetProcAddress},
            SystemInformation::OSVERSIONINFOW,
        },
        core::{s, w},
    };

    const MIN_MICA_BUILD: u32 = 22_621;
    type RtlGetVersion = unsafe extern "system" fn(*mut OSVERSIONINFOW) -> i32;

    let mut version = OSVERSIONINFOW {
        dwOSVersionInfoSize: std::mem::size_of::<OSVERSIONINFOW>() as u32,
        ..Default::default()
    };
    // SAFETY: ntdll remains loaded for the process. RtlGetVersion takes a writable
    // OSVERSIONINFOW with its size set and reports the build without manifest filtering.
    unsafe {
        let Ok(ntdll) = GetModuleHandleW(w!("ntdll.dll")) else {
            return false;
        };
        let Some(address) = GetProcAddress(ntdll, s!("RtlGetVersion")) else {
            return false;
        };
        let get_version: RtlGetVersion = std::mem::transmute(address);
        get_version(&mut version) == 0 && version.dwBuildNumber >= MIN_MICA_BUILD
    }
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn supports_window_mica() -> bool {
    false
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

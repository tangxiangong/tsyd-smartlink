//! 将诊断日志关联到实际参与编译的 NSH 视图后端，并准备移动平台的运行环境。

#[cfg(target_os = "linux")]
use nsh_platform_linux::AppView;
#[cfg(target_os = "macos")]
use nsh_platform_macos::AppView;
#[cfg(target_os = "windows")]
use nsh_platform_windows::AppView;
// iOS 宿主由 nsh 生成并链接 UIKit 后端；依赖在这里固定与桌面后端一致的版本。
#[cfg(target_os = "ios")]
use nsh_platform_ios as _;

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
    use std::{ffi::c_void, path::Path, sync::OnceLock};

    // nsh-platform-android 的库名是 `nsh`。
    use nsh::jni::{JavaVM, objects::JString, sys};

    type GetCreatedJavaVms =
        unsafe extern "system" fn(*mut *mut sys::JavaVM, sys::jsize, *mut sys::jsize) -> sys::jint;

    pub(super) fn prepare() -> Result<(), String> {
        static PREPARED: OnceLock<Result<(), String>> = OnceLock::new();
        PREPARED.get_or_init(install).clone()
    }

    /// NSH 宿主自己持有 JavaVM 且不对应用公开，凭据库（ndk-context）与数据目录（HOME）
    /// 都要从进程里已创建的虚拟机和应用上下文推导出来。
    fn install() -> Result<(), String> {
        let vm = java_vm().ok_or("未找到 Java 虚拟机")?;
        let mut env = vm
            .attach_current_thread()
            .map_err(|error| format!("附加 JNI 线程失败：{error}"))?;
        let application = env
            .call_static_method(
                "android/app/ActivityThread",
                "currentApplication",
                "()Landroid/app/Application;",
                &[],
            )
            .and_then(|value| value.l())
            .map_err(|error| format!("读取应用上下文失败：{error}"))?;
        if application.is_null() {
            return Err("应用上下文尚未创建".into());
        }
        let files = env
            .call_method(&application, "getFilesDir", "()Ljava/io/File;", &[])
            .and_then(|value| value.l())
            .and_then(|files| {
                env.call_method(&files, "getAbsolutePath", "()Ljava/lang/String;", &[])
            })
            .and_then(|value| value.l())
            .map_err(|error| format!("读取应用数据目录失败：{error}"))?;
        let files: String = env
            .get_string(&JString::from(files))
            .map_err(|error| format!("读取应用数据目录失败：{error}"))?
            .into();
        let context = env
            .new_global_ref(&application)
            .map_err(|error| format!("保存应用上下文失败：{error}"))?;
        // SAFETY: 两个指针都在进程存续期间有效：虚拟机由宿主持有，上下文是被泄漏的全局引用。
        unsafe {
            ndk_context::initialize_android_context(
                vm.get_java_vm_pointer().cast::<c_void>(),
                context.as_obj().as_raw().cast::<c_void>(),
            );
        }
        std::mem::forget(context);

        // Android 应用进程没有可写的 HOME，dirs 依赖它推导数据与日志目录。
        let writable = std::env::var_os("HOME").is_some_and(|home| {
            Path::new(&home)
                .metadata()
                .is_ok_and(|meta| meta.is_dir() && !meta.permissions().readonly())
        });
        if !writable {
            // SAFETY: 在设备服务启动后台线程读取环境变量之前设置。
            unsafe { std::env::set_var("HOME", files) };
        }
        Ok(())
    }

    fn java_vm() -> Option<JavaVM> {
        let symbol = c"JNI_GetCreatedJavaVMs";
        // SAFETY: dlsym/dlopen 只查找符号；libnativehelper 自 API 31 起公开该符号，更早的系统由 libart 导出。
        let function = unsafe {
            let mut address = libc::dlsym(libc::RTLD_DEFAULT, symbol.as_ptr());
            for library in [c"libnativehelper.so", c"libart.so"] {
                if !address.is_null() {
                    break;
                }
                let handle = libc::dlopen(library.as_ptr(), libc::RTLD_NOW);
                if !handle.is_null() {
                    address = libc::dlsym(handle, symbol.as_ptr());
                }
            }
            (!address.is_null())
                .then(|| std::mem::transmute::<*mut c_void, GetCreatedJavaVms>(address))
        }?;
        let mut vm = std::ptr::null_mut();
        let mut count = 0;
        // SAFETY: 输出缓冲区容纳一个虚拟机指针；Android 进程只有一个虚拟机。
        let status = unsafe { function(&mut vm, 1, &mut count) };
        if status != sys::JNI_OK || count < 1 || vm.is_null() {
            return None;
        }
        // SAFETY: 指针来自运行时，在进程存续期间有效。
        unsafe { JavaVM::from_raw(vm) }.ok()
    }
}

//! Android platform calls run on blocking workers, never on the activity thread.
use jni::{
    JavaVM, jni_sig, jni_str,
    objects::{JClass, JObject, JString, JValue},
};
use std::sync::Mutex;

pub(crate) fn call(action: &str, first: &str, second: &str) -> Result<Option<String>, String> {
    let ctx = ndk_context::android_context();
    // SAFETY: smartlink-native retains the application and VM for the process lifetime.
    let vm = unsafe { JavaVM::from_raw(ctx.vm().cast()) };
    vm.attach_current_thread(|env| -> Result<_, Box<dyn std::error::Error>> {
        // Duplicate the host's global reference into this JNI local frame.
        let raw = env.get_raw();
        let context = unsafe {
            let local = ((**raw).v1_2.NewLocalRef)(raw, ctx.context().cast());
            JObject::from_raw(env, local)
        };
        let loader = env.call_method(&context, jni_str!("getClassLoader"), jni_sig!("()Ljava/lang/ClassLoader;"), &[])?.l()?;
        let name = env.new_string("com.tsydmed.smartlink.NativeBridge")?;
        let class = env.call_method(&loader, jni_str!("loadClass"), jni_sig!("(Ljava/lang/String;)Ljava/lang/Class;"), &[JValue::Object(&name)])?.l()?;
        let class = env.cast_local::<JClass>(class)?;
        let args = [env.new_string(action)?, env.new_string(first)?, env.new_string(second)?];
        let result = env.call_static_method(&class, jni_str!("invoke"),
            jni_sig!("(Landroid/content/Context;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;"),
            &[JValue::Object(&context), JValue::Object(&args[0]), JValue::Object(&args[1]), JValue::Object(&args[2])])?.l()?;
        if action == "ble" {
            static READY: Mutex<bool> = Mutex::new(false);
            let mut ready = READY.lock().map_err(|_| "蓝牙初始化失败")?;
            if !*ready {
                btleplug::platform::init(env)?;
                *ready = true;
            }
        }
        if result.is_null() { return Ok(None); }
        Ok(Some(env.cast_local::<JString>(result)?.try_to_string(env)?))
    }).map_err(|error| format!("Android {action} 操作失败：{error}"))
}

fn main() {
    println!("cargo:rerun-if-changed=src/host/ios_hotspot.m");
    #[cfg(target_os = "macos")]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("ios") {
        cc::Build::new()
            .file("src/host/ios_hotspot.m")
            .flag("-fobjc-arc")
            .compile("smartlink_hotspot");
        println!("cargo:rustc-link-lib=framework=UIKit");
    }
}

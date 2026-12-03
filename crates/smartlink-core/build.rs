fn main() {
    println!("cargo:rerun-if-changed=src/host/ios_hotspot.m");
    #[cfg(target_os = "macos")]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("ios") {
        let mut hotspot = cc::Build::new();
        hotspot.file("src/host/ios_hotspot.m").flag("-fobjc-arc");
        hotspot.compile("smartlink_hotspot");

        // Rust links with -nodefaultlibs, but Objective-C @available needs Clang's target runtime.
        let output = hotspot
            .get_compiler()
            .to_command()
            .arg("-print-libgcc-file-name")
            .output()
            .expect("query the iOS Clang runtime");
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let path = std::str::from_utf8(&output.stdout).expect("UTF-8 Clang runtime path");
        let runtime = std::path::Path::new(path.trim());
        assert!(
            runtime.is_file(),
            "missing Clang runtime: {}",
            runtime.display()
        );
        println!(
            "cargo:rustc-link-search=native={}",
            runtime.parent().unwrap().display()
        );
        println!(
            "cargo:rustc-link-lib=static:-bundle,+verbatim={}",
            runtime.file_name().unwrap().to_str().unwrap()
        );
        println!("cargo:rustc-link-lib=framework=UIKit");
    }
}

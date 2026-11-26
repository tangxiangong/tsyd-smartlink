use std::{env, fs, io, path::PathBuf};

fn main() -> io::Result<()> {
    // NSH 转发清单会改变 Cargo 清单目录，构建脚本的源路径仍指向原 crate。
    let build_script = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(file!());
    let notes_root = build_script
        .parent()
        .expect("Cargo build script must have a source directory")
        .join("../../release-notes");
    let notes = notes_root.join(concat!("v", env!("CARGO_PKG_VERSION")));
    let output = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo sets OUT_DIR"));

    for name in ["zh-CN.md", "en.md"] {
        let source = notes.join(name);
        let dest = output.join(name);
        match fs::copy(&source, &dest) {
            Ok(_) => println!("cargo:rerun-if-changed={}", source.display()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                // 开发版本可以先调整版本号，发布流程另行校验双语说明。
                println!("cargo:rerun-if-changed={}", notes_root.display());
                fs::write(dest, [])?;
            }
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

use std::path::PathBuf;
use std::process::Command;

fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let guard = "src/adapters/webkit_guard.m";
        println!("cargo:rerun-if-changed={guard}");
        cc::Build::new()
            .file(guard)
            .flag("-fobjc-exceptions")
            .compile("webkit_guard");
    }
    link_clang_runtime();
    link_whisper_blas();
    tauri_build::build()
}

/// whisper-rs-sys links whisper.cpp's BLAS backend (Accelerate, on a Mac) only when its build
/// script runs on macOS: it asks `cfg!(target_os = "macos")`, which in a build script names the
/// machine that compiles, not the one the program is for. Compiled for macOS on Linux the archive
/// is built but left out of the link, and the link fails on the missing `ggml_backend_blas_*`.
fn link_whisper_blas() {
    let for_macos = std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos");
    if for_macos && !cfg!(target_os = "macos") {
        println!("cargo:rustc-link-lib=static=ggml-blas");
    }
}

/// whisper.cpp's Metal backend is Objective-C that checks the OS version with `@available`, and
/// clang turns that into a call to `__isPlatformVersionAtLeast`. The symbol lives in clang's own
/// runtime library, which the final link does not always pull in (it did not on the macOS release
/// runner), so the build failed with "symbol(s) not found". Naming the archive at the end of the
/// link line supplies it; where the linker already has the symbol, the archive is simply not used.
/// Compiled for macOS on Linux there is no Xcode clang to ask, and Zig, the linker there, has the
/// symbol in its own runtime.
fn link_clang_runtime() {
    println!("cargo:rerun-if-changed=build.rs");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") || !cfg!(target_os = "macos")
    {
        return;
    }
    let resource_dir = Command::new("xcrun")
        .args(["clang", "--print-resource-dir"])
        .output()
        .ok()
        .filter(|output| output.status.success())
        .or_else(|| {
            Command::new("clang")
                .arg("--print-resource-dir")
                .output()
                .ok()
                .filter(|output| output.status.success())
        });
    let Some(output) = resource_dir else { return };
    let runtime = PathBuf::from(String::from_utf8_lossy(&output.stdout).trim())
        .join("lib/darwin/libclang_rt.osx.a");
    if runtime.is_file() {
        println!("cargo:rustc-link-arg={}", runtime.display());
    }
}

use std::path::PathBuf;
use std::process::Command;

fn main() {
    command_policy();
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

// crates.io includes the compiled guest so cargo install needs no Wasm toolchain.
fn command_policy() {
    let root = PathBuf::from("../packages/command-policy");
    let output = if root.join("Cargo.toml").exists() {
        for path in ["src", "Cargo.toml", "Cargo.lock"] {
            println!("cargo:rerun-if-changed={}", root.join(path).display());
        }
        for path in ["shell", "allowed"] {
            println!("cargo:rerun-if-changed=src/evaluator/{path}.rs");
        }
        let mut cargo = Command::new(std::env::var_os("CARGO").unwrap());
        // A native system Rust installation may precede rustup on PATH.
        if let Ok(rustc) = Command::new("rustup").args(["which", "rustc"]).output()
            && rustc.status.success()
        {
            cargo.env("RUSTC", String::from_utf8_lossy(&rustc.stdout).trim());
        }
        let target = root.canonicalize().unwrap().join("target");
        let status = cargo
            .env_remove("CARGO_ENCODED_RUSTFLAGS")
            .env_remove("RUSTFLAGS")
            .current_dir(&root)
            .args([
                "build",
                "--release",
                "--locked",
                "--target",
                "wasm32-unknown-unknown",
                "--target-dir",
            ])
            .arg(&target)
            .status()
            .expect("start command-policy build");
        assert!(
            status.success(),
            "install the Wasm target with rustup target add wasm32-unknown-unknown"
        );
        target.join("wasm32-unknown-unknown/release/command_policy.wasm")
    } else {
        std::env::current_dir().unwrap().join("command_policy.wasm")
    };
    println!("cargo:rustc-env=COMMAND_POLICY_WASM={}", output.display());
}

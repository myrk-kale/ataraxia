#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::process::ExitCode;

/// The line `ataraxia --version` prints.
fn version_line() -> String {
    format!("ataraxia {}", env!("CARGO_PKG_VERSION"))
}

/// Whether the program was started under the name git gives `git parhel`. The app puts a link
/// with that name on its agents' path (see `adapters::worktrees`), so `git parhel add` runs the
/// copy of parhel that is built into this binary.
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn started_as_git_parhel(program: Option<&std::ffi::OsStr>) -> bool {
    program
        .and_then(|program| std::path::Path::new(program).file_name())
        .is_some_and(|name| name == "git-parhel")
}

fn main() -> ExitCode {
    #[cfg(windows)]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--ataraxia-sandbox")) {
        match ataraxia_lib::adapters::agents::run_windows_sandbox() {
            Ok(code) => std::process::exit(code),
            Err(error) => {
                eprintln!("{error}");
                return ExitCode::FAILURE;
            }
        }
    }
    // Answered before anything starts the app or opens a window.
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    if started_as_git_parhel(std::env::args_os().next().as_deref()) {
        return parhel::run(std::env::args_os());
    }
    if matches!(std::env::args().nth(1).as_deref(), Some("--version" | "-V")) {
        println!("{}", version_line());
        return ExitCode::SUCCESS;
    }
    ataraxia_lib::run();
    ExitCode::SUCCESS
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_version_line_names_the_program_and_the_crate_version() {
        let line = version_line();
        assert_eq!(line, format!("ataraxia {}", env!("CARGO_PKG_VERSION")));
        assert!(!line.contains('\n'));
        assert!(line.split(' ').nth(1).is_some_and(|v| v.contains('.')));
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn only_the_name_git_gives_to_git_parhel_starts_parhel() {
        use std::ffi::OsStr;
        for name in ["git-parhel", "/data/bin/git-parhel", "./git-parhel"] {
            assert!(started_as_git_parhel(Some(OsStr::new(name))), "{name}");
        }
        for name in [
            "ataraxia",
            "/Applications/Ataraxia.app/Contents/MacOS/ataraxia",
            "git-parhel2",
            "my-git-parhel",
        ] {
            assert!(!started_as_git_parhel(Some(OsStr::new(name))), "{name}");
        }
        assert!(!started_as_git_parhel(None));
    }
}

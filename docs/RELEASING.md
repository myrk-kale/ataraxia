# Releasing Ataraxia

Everything a release contains is built by GitHub Actions. Nothing is built or uploaded from a laptop, and
no job runs on a Mac or on Windows: Linux is built natively on Ubuntu 22.04, while macOS and Windows are
compiled on Linux (see "macOS without a Mac" and "Windows without Windows").

```text
git tag vX.Y.Z  ──►  Release workflow
                      ├─ ci                CI workflow: lint, typecheck, tests, build, cargo fmt/test/check
                      ├─ version           Cargo.toml, tauri.conf.json, the tag and the CHANGELOG agree
                      ├─ build  (x4)       macOS universal · Linux x86_64 · Linux aarch64 · Windows x64
                      │                    Linux smoke-tests the binary (`--version`, and that it answers as
                      │                    `git-parhel`); macOS and Windows outputs are inspected, not run.
                      │                    Each signs the package the in-app updater installs and attests its files
                      ├─ release           writes latest.json, checks the files and their checksums,
                      │                    creates the GitHub release
                      ├─ homebrew          installs the formula on Linux, checks the macOS app, then pushes to the tap
                      └─ crates            dispatches crates.yml, which publishes the crate
```

## What a release carries

| Platform | Files |
| --- | --- |
| macOS (universal: Apple silicon and Intel) | `ataraxia-vX.Y.Z-universal-apple-darwin.app.tar.gz` (`Ataraxia.app`, for the cask) and `….tar.gz` (the bare binary, for the formula and `cargo binstall`). There is no installer: macOS is installed with brew |
| Linux x86_64 and aarch64 (built on Ubuntu 22.04) | `….deb`, `….rpm`, `….AppImage`, `….tar.gz`, for each architecture |
| Windows x64 | `….-setup.exe` (NSIS installer, per user or per machine), `….msi` |

Each has a `.sha256`. Four of them also have a `.sig`, the minisign signature the app checks before it
installs an update (the macOS `.app.tar.gz`, the two AppImages and the Windows `-setup.exe`), and the release
carries `latest.json`, the manifest the app reads to find them (see "In-app updates"). That makes 29 files. The Homebrew formula (`brew install myrk-kale/tap/ataraxia`, the binary on macOS and
Linux) and the cask (`brew install --cask myrk-kale/tap/ataraxia`, `Ataraxia.app` in Applications on
macOS) are generated from those checksums by `packaging/render.sh`. The Homebrew workflow installs the
formula on Linux and, since it cannot install the cask without a Mac, downloads the app the cask names and
checks it with `scripts/check-macos-app.sh` before it pushes anything. The crate is `ataraxia-ide` (the name `ataraxia` on crates.io belongs to
another project); its binary is still `ataraxia`.

## macOS without a Mac

The macOS build runs on `ubuntu-24.04`, in `.github/actions/macos-cross` and `scripts/build-macos.sh`:

- **Zig** is the C, C++ and Objective-C compiler and the linker for the macOS target, driven by
  `cargo-zigbuild`. whisper.cpp (with Metal), SQLite and tree-sitter are compiled that way too.
- **The macOS SDK** supplies the system headers and the framework stubs (AppKit, WebKit, Metal, Accelerate...)
  the linker reads. It is the `MacOSX15.5.sdk` archive from `joseluisq/macosx-sdks`, the one the cargo-zigbuild
  Docker images use, pinned by its sha256 in the action and cached between runs. To move to a newer SDK, change
  the version and the hash there. Apple's license allows its SDKs on Apple hardware only, so using the archive
  on a Linux runner is a choice the project makes.
- **The app** is put together by the script, because Tauri's bundler makes a `.app` only on a Mac: the universal
  binary (`universal2-apple-darwin`, both architectures in one file), the icon and an `Info.plist` made from
  `tauri.conf.json` and `src-tauri/Info.plist`. **rcodesign** signs it ad hoc, as the app has always been (no
  Developer ID, so no notarization; the cask removes the quarantine mark).
- `src-tauri/build.rs` adds what a build script that asks "am I on a Mac?" gets wrong when the Mac is only the
  target: the BLAS backend of whisper.cpp.

What a Linux machine cannot do is run the result. The pull request's `Compile for macOS` job builds and links
the app and its tests for Apple silicon, so a macOS-only change that does not compile is found there, but the
tests of macOS-only code are not run anywhere any more. `scripts/check-macos-app.sh` inspects the finished
app (version, both architectures, the frameworks it is linked against, Metal among them, the signature) in
the release and in the Homebrew workflow. Open the first release built this way on a Mac before trusting it.

## Windows without Windows

The Windows build runs on `ubuntu-24.04`, in `.github/actions/windows-cross` and `scripts/build-windows.sh`:

- **`cargo-xwin` + Clang/LLD** compile and link `x86_64-pc-windows-msvc` against Microsoft's CRT and
  Windows SDK headers and libraries, cached between runs in `~/xwin-cache`. We target `windows-msvc`
  instead of `windows-gnu` (Zig's bundled MinGW) because Tauri links `WebView2LoaderStatic.lib`
  statically only on MSVC (GNU falls back to shipping `WebView2Loader.dll`), and the in-app updater
  and release assets keep the `x86_64-pc-windows-msvc` target naming.
- **Clang 19**: Microsoft's C++ standard library refuses an older one, and Ubuntu 24.04 defaults to
  18, so the action installs LLVM 19 and puts it first on the `PATH`.
- **`XWIN_CROSS_COMPILER=clang-cl`** compiles the C and C++ of `ring`, `whisper.cpp`, SQLite and
  tree-sitter with Clang's MSVC-style driver, next to `lld-link`, `llvm-lib` and `llvm-rc`
  (`tauri-winres`). The GNU-style `clang` driver does not work: the build scripts then pass `-fPIC`,
  which an MSVC target refuses. `GGML_NATIVE=OFF` stops whisper.cpp from tuning to the runner's CPU.
- **NSIS (`-setup.exe`)** is built directly on Linux by `tauri build --runner cargo-xwin --bundles nsis`
  using Ubuntu's `makensis`.
- **MSI (`.msi`)** is built by `scripts/build-windows.sh` with `wixl` (the `wixl` package; `msiinfo`
  and `msibuild` come from `msitools`), since Tauri's WiX bundler runs only on Windows. It keeps what
  Tauri's MSI did: the same `UpgradeCode` and manufacturer, so an earlier MSI is replaced in place;
  upgrades and downgrades; the previous install folder; the Start menu, desktop and uninstall
  shortcuts; the notification identifier; and the WebView2 download when the machine has none. What it
  does not have is the setup wizard: `msiexec` shows only a progress window (another folder is given
  as `INSTALLDIR=…`), there is no "launch now" box, and an upgrade brings a deleted desktop shortcut
  back.

As with macOS, a Linux runner cannot execute Windows binaries. The pull request's `Compile on windows-latest`
job (name kept to match `main`'s branch protection rule) compiles and links the app and its tests for
`x86_64-pc-windows-msvc`, and `scripts/check-windows-packages.sh` inspects the PE binary, NSIS installer
and MSI tables in the release workflow. Open the first release built this way on a real Windows machine,
from both installers, before trusting it.

## Cutting a release

0. Update the welcome tour and What's new for what the release adds: a page for each visible feature at the
   top of `apps/desktop/src/whatsnew/pages.ts` (a new id, its own animation in
   `apps/desktop/src/onboarding/scenes/`; never edit or reuse the id of an earlier page) and the same things
   in `apps/desktop/src/onboarding/slides.ts`, for whoever arrives later.
1. Put the new version in `src-tauri/Cargo.toml` and in `src-tauri/tauri.conf.json` (the workflow refuses
   to run if they differ), and run `cargo check` so `src-tauri/Cargo.lock` follows.
2. In `CHANGELOG.md`, move what is under `[Unreleased]` to a new `## [X.Y.Z] - date` section. Its text
   is the release notes.
3. Merge that through a pull request, and wait for the CI.
4. Tag the merge commit and push the tag:

   ```bash
   git tag v0.2.0 && git push origin v0.2.0
   ```

The workflow does the rest. A tag that is not `v<Cargo version>`, or a version without a CHANGELOG
section, stops it before anything is built.

## Rehearsing

**Actions > Release > Run workflow** builds every package exactly as a tag would and keeps the files on
the run (as `dist-*` artifacts), but publishes nothing: no release, no tap, no crate. Do it after
touching the pipeline, or the bundle settings in `src-tauri/tauri.conf.json`.

## One-time setup

These live in the repository settings (Settings > Secrets and variables > Actions).

| Name | Kind | What it is |
| --- | --- | --- |
| `HOMEBREW_TAP_DEPLOY_KEY` | secret | The private half of an SSH key whose public half is a deploy key, with write access, on `myrk-kale/homebrew-tap` |
| `TAURI_SIGNING_PRIVATE_KEY` | secret | The private updater key: the text of `~/.tauri/ataraxia-updater.key`. A tag without it is stopped by the version job |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | secret | The key's password. Leave it out when the key has none (the current one has none) |
| `PUBLISH_CRATE` | variable | `true` to publish the crate in a release; anything else skips it |

The required checks of `main` (Settings > Branches) are `frontend`, `rust`, `Compile on windows-latest` and
`Compile for macOS`; a job renamed in `ci.yml` has to be renamed there too.

The tap is shared with other projects; this one adds `Formula/ataraxia.rb` and `Casks/ataraxia.rb`. The crate needs no secret: it
is published with Trusted Publishing (below).

## Trusted Publishing on crates.io

`crates.yml` publishes without any stored token. On each run GitHub gives the job an OIDC token, and
`rust-lang/crates-io-auth-action` exchanges it for a short-lived crates.io token limited to the crate.
The setting that makes crates.io accept this is on the crate's page, Settings > Trusted Publishing:
repository `myrk-kale/ataraxia`, workflow `crates.yml`, no environment. If the repository or the
workflow file is renamed, that entry has to be changed too.

The same page has a switch that requires Trusted Publishing for every new version, which turns off
publishing with an API token altogether.

To check the setup without publishing, run **Actions > crates.io > Run workflow** with a tag that is
already published: the sign-in runs first, and the publish is skipped.

## In-app updates

A running app looks for a newer release a few seconds after it opens and every six hours. It reads
`https://github.com/myrk-kale/ataraxia/releases/latest/download/latest.json`, which lists, per platform, the
package to download and its signature. When the version there is newer it offers it; if the person agrees, the
app downloads the package, checks the signature against the public key in `src-tauri/tauri.conf.json`
(`plugins.updater.pubkey`), installs it, and restarts.

| Platform | Package the updater installs | Notes |
| --- | --- | --- |
| macOS | the universal `.app.tar.gz` | replaces `Ataraxia.app` where it is; asks for an administrator password if the folder is not writable. Never offered to the bare binary (Homebrew formula, `cargo install`) |
| Windows | the `-setup.exe`, in passive mode | the installer closes the app and starts it again |
| Linux | the `.AppImage` of its architecture | only when the app was started from an AppImage. A `.deb` or `.rpm` belongs to the package manager and is never offered an update |

A version that already contains this feature can update itself; one released before it cannot, and has to be
updated by hand once (`brew upgrade`, or the installer).

The key pair is made once with `tauri signer generate`. The public half is in `tauri.conf.json`; the private
half is the secret above. **Keep a copy of the private key somewhere safe.** If it is lost, no installed app
can be updated again: they trust only the public key they were built with, so a new key has to be shipped by
hand in a release people install themselves. If it leaks, treat it the same way: replace the pair and ship the
new public key by hand.

`scripts/sign-updater-files.sh` signs the packages and `scripts/make-latest-json.sh` writes the manifest; both can
be run on a folder of release files to see what a release would publish. A rehearsal (Actions > Release > Run
workflow) signs too, when the secret is there.

## Re-running a part

- The tap, for a tag that is already released: **Actions > Homebrew > Run workflow**, with the tag.
  The scripts come from `main`, so a fix there applies to an existing release.
- The crate: **Actions > crates.io > Run workflow**, with the tag. It skips a version that is already
  published.

## Not done yet

- **Signing.** The Windows installer is not Authenticode-signed, so SmartScreen warns on first run (the
  README says what to click). The macOS app is not signed or notarised with an Apple Developer ID; the cask
  removes the quarantine mark instead. Signing either would add a certificate as a secret and a step in the
  `build` job; `tauri build` reads them from environment variables.
- **Windows on Arm** and a Linux `musl` build.

//! Native PTY adapter (portable-pty).

#[cfg(target_os = "macos")]
mod browser;
mod native;

pub use native::NativePtyHost;

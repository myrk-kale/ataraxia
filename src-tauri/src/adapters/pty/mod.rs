//! Native PTY adapter (portable-pty).

#[cfg(target_os = "macos")]
mod native;

pub use native::NativePtyHost;

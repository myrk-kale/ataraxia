//! Starting other programs.

use std::ffi::OsStr;
use std::process::Command;

/// The app has no console on Windows, so each console program it starts (`git`, an agent CLI)
/// opens a window of its own unless it carries this flag.
#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// `Command::new` for what the app starts: no window opens for it.
pub fn command(program: impl AsRef<OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut command = Command::new(program);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, CREATE_NO_WINDOW);
    command
}

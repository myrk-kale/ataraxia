//! The companion's window.
//!
//! The companion is not drawn inside the app's windows: it has a small window of its own, with no
//! frame and a see-through background, that floats above everything else on every desktop. That is
//! what lets it stand anywhere on the screen, other programs included. The window is the same web
//! page as the app's, opened with `?pet`, and it takes what to show from the app's first window
//! (see `pet/bridge.ts`).
//!
//! It is made when the companion is turned on and closed when it is turned off, or when the last
//! window of the app goes.

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

use super::map_error;
use crate::domain::{Error, ErrorCode, Result};

/// The label of the companion's window.
pub const PET_WINDOW: &str = "pet";

/// The room the window starts with, in logical pixels; the page sizes it as soon as it is there.
const START_SIZE: f64 = 160.0;

fn io(error: impl ToString) -> Error {
    Error::new(ErrorCode::Io, error.to_string())
}

/// Opens the companion's window, or does nothing when it is already there. It starts hidden: the
/// page puts it where it was left, then shows it, so it never flashes in the wrong place.
fn show(app: &AppHandle) -> Result<()> {
    if app.get_webview_window(PET_WINDOW).is_some() {
        return Ok(());
    }
    WebviewWindowBuilder::new(app, PET_WINDOW, WebviewUrl::App("index.html?pet".into()))
        .title("Ataraxia companion")
        .inner_size(START_SIZE, START_SIZE)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .minimizable(false)
        .maximizable(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .accept_first_mouse(true)
        .build()
        .map(|_| ())
        .map_err(io)
}

/// Closes the companion's window, when there is one.
fn hide(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(PET_WINDOW) {
        let _ = window.destroy();
    }
}

/// Turns the companion's window on or off.
#[tauri::command(async)]
pub fn pet_window(app: AppHandle, on: bool) -> std::result::Result<(), String> {
    if on {
        show(&app).map_err(map_error)
    } else {
        hide(&app);
        Ok(())
    }
}

/// The companion has no reason to stay once the app has no window left.
pub fn close_when_alone(app: &AppHandle, closing: &str) {
    let others = super::windows::labels(app)
        .into_iter()
        .any(|label| label != closing);
    if !others {
        hide(app);
    }
}

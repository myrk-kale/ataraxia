//! The application menu (the menu bar on macOS).
//!
//! Tauri's default menu, plus a `New Window` entry in the app menu (the one named after the app),
//! right under `About`. Selecting it opens a window
//! the same way the `window_open` command does. The accelerator belongs to the menu alone: on macOS
//! the menu takes the key press before the page sees it, so the shortcut the interface handles
//! itself (Ctrl/⌘ Shift N) does not open a second window.
//!
//! Only macOS gets it. The other platforms keep their windows without a menu bar.

use tauri::menu::MenuEvent;
use tauri::{AppHandle, Runtime};

/// The id of the `New Window` entry.
pub const NEW_WINDOW_ID: &str = "new-window";

/// Whether the menu event is the `New Window` entry.
fn is_new_window(id: &str) -> bool {
    id == NEW_WINDOW_ID
}

/// Gives the app its menu. A no-op outside macOS.
pub fn install<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    {
        use tauri::menu::{Menu, MenuItem};

        let menu = Menu::default(app)?;
        // On macOS the first submenu is the app menu: `About`, a separator, `Services`, and so on.
        let app_menu = menu
            .items()?
            .into_iter()
            .find_map(|item| item.as_submenu().cloned());
        if let Some(app_menu) = app_menu {
            let new_window = MenuItem::with_id(
                app,
                NEW_WINDOW_ID,
                "New Window",
                true,
                Some("CmdOrCtrl+Shift+N"),
            )?;
            // Position 1 is right under `About`, ahead of the separator that follows it.
            app_menu.insert(&new_window, 1)?;
        }
        app.set_menu(menu)?;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
    Ok(())
}

/// Handles a selected menu entry. The menu is shared by every window, so the new window opens
/// where the focus is.
pub fn on_menu_event(app: &AppHandle, event: MenuEvent) {
    if !is_new_window(event.id().as_ref()) {
        return;
    }
    let app = app.clone();
    // Building a window waits on the main thread, which is the one that delivers this event.
    std::thread::spawn(move || {
        if let Err(error) = super::windows::open_from_focus(&app) {
            eprintln!("ataraxia: could not open a window: {error}");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_new_window_entry_is_recognised() {
        assert!(is_new_window(NEW_WINDOW_ID));
        assert!(!is_new_window("quit"));
        assert!(!is_new_window(""));
    }
}

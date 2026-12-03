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
    let window =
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
            .map_err(io)?;
    #[cfg(target_os = "macos")]
    detach_from_app(&window);
    #[cfg(not(target_os = "macos"))]
    let _ = window;
    Ok(())
}

/// Makes the window stand on its own on macOS, apart from the app's other windows:
///
/// - it floats above the windows of every other program, full-screen ones included, and on every
///   desktop (tao only asks for the floating level and "all workspaces", which a full-screen
///   program's own space ignores);
/// - hiding the app (Cmd+H) or switching away from it does not take it off the screen;
/// - it is out of the Window menu and the window cycle, so it is never picked as "the window"
///   when someone minimizes or cycles through the app's windows;
/// - clicking or dragging it does not bring the app forward, so it never pulls the screen away from
///   the program in front.
///
/// A full-screen program's space only lets in non-activating panels of other apps, not ordinary
/// windows, whatever their level or collection behaviour. So the window becomes one: its class is
/// switched to [`panel_class`] and it gets the non-activating style.
#[cfg(target_os = "macos")]
fn detach_from_app(window: &tauri::WebviewWindow) {
    use objc2::runtime::AnyObject;
    use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior, NSWindowStyleMask};

    /// `NSStatusWindowLevel`: above the floating level, as the system's own overlays are.
    const STATUS_LEVEL: isize = 25;

    let Ok(pointer) = window.ns_window() else {
        return;
    };
    let address = pointer as usize;
    let _ = window.run_on_main_thread(move || {
        // SAFETY: the pointer is this window's `NSWindow`, which lives until the window is
        // destroyed; the closure runs on the main thread, as AppKit asks, before that can happen
        // (the window is only destroyed by `hide`, which also goes through the main thread).
        let ns_window = unsafe { &*(address as *const NSWindow) };
        let object: &AnyObject = ns_window.as_ref();
        let panel = panel_class();
        // Only when the object has room for the panel's instance variables, which it has: NSPanel
        // adds none to NSWindow, and the panel class repeats tao's single one.
        if panel.instance_size() <= object.class().instance_size() {
            // SAFETY: the window was made as tao's subclass of NSWindow; the panel class descends
            // from NSWindow through NSPanel with the same instance variables at the same places
            // (checked just above for the size), and stays registered for the life of the process.
            unsafe { AnyObject::set_class(object, panel) };
            ns_window.setStyleMask(ns_window.styleMask() | NSWindowStyleMask::NonactivatingPanel);
        }
        ns_window.setLevel(STATUS_LEVEL);
        ns_window.setHidesOnDeactivate(false);
        ns_window.setCanHide(false);
        ns_window.setExcludedFromWindowsMenu(true);
        ns_window.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary
                | NSWindowCollectionBehavior::Stationary
                | NSWindowCollectionBehavior::IgnoresCycle,
        );
    });
}

/// The class the companion's window takes on macOS: an `NSPanel` that can take the keyboard (so its
/// buttons answer keys too) but never becomes the app's main window.
///
/// It replaces tao's own window class, `TaoWindow`, so it carries the one instance variable tao
/// keeps there, `focusable`, at the same place: tao still writes it if the window's focusability is
/// ever changed. What else `TaoWindow` does (dragging by the background, which the companion does
/// not use) is left out.
#[cfg(target_os = "macos")]
fn panel_class() -> &'static objc2::runtime::AnyClass {
    use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, Sel};
    use objc2::sel;
    use std::sync::OnceLock;

    extern "C-unwind" fn yes(_: &AnyObject, _: Sel) -> Bool {
        Bool::YES
    }
    extern "C-unwind" fn no(_: &AnyObject, _: Sel) -> Bool {
        Bool::NO
    }

    static CLASS: OnceLock<&'static AnyClass> = OnceLock::new();
    CLASS.get_or_init(|| {
        let superclass = AnyClass::get(c"NSPanel").expect("AppKit defines NSPanel");
        let mut builder = ClassBuilder::new(c"AtaraxiaCompanionPanel", superclass)
            .expect("the companion's panel class is registered once");
        builder.add_ivar::<Bool>(c"focusable");
        // SAFETY: both methods have the signature AppKit gives the selectors: no argument, BOOL.
        unsafe {
            builder.add_method(
                sel!(canBecomeKeyWindow),
                yes as extern "C-unwind" fn(_, _) -> _,
            );
            builder.add_method(
                sel!(canBecomeMainWindow),
                no as extern "C-unwind" fn(_, _) -> _,
            );
        }
        builder.register()
    })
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

/// Whether any window of the app is on screen: not hidden, not minimized. The companion does not
/// count, though macOS does count it.
pub fn app_on_screen(app: &AppHandle) -> bool {
    super::windows::labels(app).iter().any(|label| {
        app.get_window(label).is_some_and(|window| {
            window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false)
        })
    })
}

/// The app was opened again (the Dock icon, the app switcher, the Applications folder). macOS only
/// brings a minimized window back when the app has no visible window, and the companion is one, so
/// that is done here: the first window comes back when nothing else of the app is on screen.
#[cfg(target_os = "macos")]
pub fn reopened(app: &AppHandle) {
    if app_on_screen(app) {
        return;
    }
    let Some(label) = super::windows::labels(app).into_iter().next() else {
        return;
    };
    if let Some(window) = app.get_window(&label) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

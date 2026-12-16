//! The newer releases of the agent CLIs, and updating them from the app. The logic is in
//! `adapters::agents::harness_updates`; this is the part that talks to the window.

use std::collections::HashSet;

use parking_lot::Mutex;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::adapters::agents::harness_updates::{
    self as updates, HarnessRelease, Internet, ThisMachine,
};
use crate::domain::agent::ProviderKind;

/// What the last look found, and the updates that are running now.
#[derive(Default)]
pub struct HarnessReleases {
    found: Mutex<Vec<HarnessRelease>>,
    running: Mutex<HashSet<ProviderKind>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateLine<'a> {
    provider: ProviderKind,
    line: &'a str,
}

/// Looks at the installed agents and at what their makers have published, and says what it found.
/// Offline, it says what it can: an agent whose newest release could not be looked up is never
/// called outdated.
#[tauri::command(async)]
pub fn harness_updates_check(releases: State<'_, HarnessReleases>) -> Vec<HarnessRelease> {
    let found = updates::check(&ThisMachine, &Internet);
    *releases.found.lock() = found.clone();
    found
}

/// What the last look found, without looking again.
#[tauri::command]
pub fn harness_updates_list(releases: State<'_, HarnessReleases>) -> Vec<HarnessRelease> {
    releases.found.lock().clone()
}

/// Starts updating one agent and returns at once. What it prints goes out as `harness://update-line`,
/// and its end as `harness://update-done` with the version that is installed after it. One update of
/// an agent at a time.
#[tauri::command]
pub fn harness_update_run(
    app: AppHandle,
    releases: State<'_, HarnessReleases>,
    provider: ProviderKind,
) -> std::result::Result<(), String> {
    if !releases.running.lock().insert(provider) {
        return Err("it is already being updated".to_string());
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        let emit_line = |line: &str| {
            let _ = handle.emit("harness://update-line", UpdateLine { provider, line });
        };
        let outcome = updates::update(provider, &ThisMachine, emit_line);
        let done = match outcome {
            Ok(outcome) => outcome,
            Err(error) => updates::UpdateOutcome {
                provider,
                ok: false,
                message: error.message,
                installed: None,
            },
        };
        let state = handle.state::<HarnessReleases>();
        state.running.lock().remove(&provider);
        // Look again: the installed version changed (or it should have).
        let found = updates::check(&ThisMachine, &Internet);
        *state.found.lock() = found.clone();
        let _ = handle.emit("harness://update-done", &done);
        let _ = handle.emit("harness://updates", &found);
    });
    Ok(())
}

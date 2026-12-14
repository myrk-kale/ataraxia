import { I18nProvider } from "@heroui/react";
import React from "react";
import ReactDOM from "react-dom/client";
import { AppShell } from "./app/AppShell";
import { AppearanceProvider } from "./app/appearance/store";
import { installContextMenu } from "./app/contextMenuTauri";
import { Intro } from "./intro/Intro";
import { introEnabled } from "./intro/timeline";
import "./styles/index.css";

/** The companion's window is this same page, opened with `?pet`: only the companion is drawn. */
const isPetWindow = new URLSearchParams(window.location.search).has("pet");
/** The window that keeps remote mode's connection is this page too, opened with `?remote`: nothing is drawn. */
const isRemoteWindow = new URLSearchParams(window.location.search).has("remote");

async function start() {
  if (isRemoteWindow) {
    const { startRemoteHost } = await import("./remote/host");
    await startRemoteHost();
    return;
  }
  if (isPetWindow) {
    document.documentElement.classList.add("pet-window");
    const { PetWindow } = await import("./pet/PetWindow");
    ReactDOM.createRoot(document.getElementById("root")!).render(
      <React.StrictMode>
        <AppearanceProvider>
          <PetWindow />
        </AppearanceProvider>
      </React.StrictMode>,
    );
    return;
  }
  if (introEnabled()) {
    document.documentElement.setAttribute("data-intro-running", "");
  }
  if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) {
    await import("./dev/tauriMock");
  }
  installContextMenu();
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <I18nProvider locale="en-US">
        <AppearanceProvider>
          <AppShell />
          <Intro />
        </AppearanceProvider>
      </I18nProvider>
    </React.StrictMode>,
  );
}

void start();

import "@fontsource-variable/geist/index.css";
import "@fontsource-variable/geist-mono/index.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ConnectionProvider } from "./lib/connection";
import { capturePairingLink } from "./lib/pairingLink";
import { applyTheme, readTheme } from "./lib/theme";
import "./styles.css";

applyTheme(readTheme());
// A pairing link carries a secret in the address: take it out before anything else sees it.
capturePairingLink();

if (import.meta.env.DEV && location.hash === "#demo") {
  void import("./dev/demoHost").then((demo) => demo.startDemo());
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ConnectionProvider>
      <App />
    </ConnectionProvider>
  </StrictMode>,
);

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => void navigator.serviceWorker.register("/sw.js").catch(() => undefined));
}

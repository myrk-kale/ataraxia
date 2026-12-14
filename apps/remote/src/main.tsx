import "@fontsource-variable/geist/index.css";
import "@fontsource-variable/geist-mono/index.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ConnectionProvider } from "./lib/connection";
import { capturePairingLink } from "./lib/pairingLink";
import { applyAppearance, followSystemTheme } from "./lib/theme";
import "./styles.css";

applyAppearance();
followSystemTheme();
// Read before the pairing link is taken out of the address: "#demo" is not a link.
const demo = import.meta.env.DEV && location.hash === "#demo";
// A pairing link carries a secret in the address: take it out before anything else sees it.
capturePairingLink();

if (demo) {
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

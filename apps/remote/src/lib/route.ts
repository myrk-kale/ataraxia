import { useEffect, useState } from "react";
import { flushSync } from "react-dom";

export type Route = { name: "home" } | { name: "chat"; id: string } | { name: "new" } | { name: "settings" };

export function parse(hash: string): Route {
  const path = hash.replace(/^#/, "");
  const chat = /^\/chat\/([\w-]+)$/.exec(path);
  if (chat) {
    return { name: "chat", id: chat[1]! };
  }
  if (path === "/new") {
    return { name: "new" };
  }
  if (path === "/settings") {
    return { name: "settings" };
  }
  return { name: "home" };
}

type Motion = "forward" | "back" | null;

/** Set only by what a person did in the app; the system's own back gesture already animates and must not be animated twice. */
let pending: Motion = null;

function reducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parse(location.hash));
  useEffect(() => {
    const change = () => {
      const next = parse(location.hash);
      const motion = pending;
      pending = null;
      const root = document.documentElement;
      if (motion && !reducedMotion() && typeof document.startViewTransition === "function") {
        root.dataset.nav = motion;
        const transition = document.startViewTransition(() => flushSync(() => setRoute(next)));
        void transition.finished.finally(() => delete root.dataset.nav);
      } else {
        setRoute(next);
      }
    };
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  return route;
}

/** Opens a screen. Going into a chat slides in from the right; the tabs switch without a slide. */
export function go(path: string) {
  if (location.hash.replace(/^#/, "") === path) {
    return;
  }
  pending = path.startsWith("/chat/") ? "forward" : null;
  location.hash = path;
}

/** Back where the person came from, or home when this page was opened directly. */
export function back() {
  pending = "back";
  if (history.length > 1) {
    history.back();
  } else {
    location.hash = "/";
  }
}

import { useEffect, useState } from "react";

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

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parse(location.hash));
  useEffect(() => {
    const change = () => setRoute(parse(location.hash));
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  return route;
}

export function go(path: string) {
  location.hash = path;
}

/** Back where the person came from, or home when this page was opened directly. */
export function back() {
  if (history.length > 1) {
    history.back();
  } else {
    location.hash = "/";
  }
}

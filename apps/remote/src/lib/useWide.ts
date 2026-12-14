import { useSyncExternalStore } from "react";

const QUERY = "(min-width: 1024px)";

/** The tablet/desktop layout (a sidebar) rather than the phone's (tabs). Only one of them is ever mounted. */
export function useWide(): boolean {
  return useSyncExternalStore(
    (listener) => {
      const query = matchMedia(QUERY);
      query.addEventListener("change", listener);
      return () => query.removeEventListener("change", listener);
    },
    () => matchMedia(QUERY).matches,
    () => false,
  );
}

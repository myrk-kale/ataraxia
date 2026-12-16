import { useEffect } from "react";

/** Set on the page while its window is not the one in use. */
export const IDLE_ATTRIBUTE = "data-window-idle";

/**
 * Marks the page while its window has no focus, so the stylesheet can stop the decoration that
 * loops forever (the background's slide): nobody is watching it, and it keeps the web view and the
 * GPU process composing frames. It goes on from where it stopped. Loaders and spinners are not
 * decoration: they say the app is working, and they keep moving.
 */
export function useWindowIdle(): void {
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => root.toggleAttribute(IDLE_ATTRIBUTE, !document.hasFocus());
    sync();
    window.addEventListener("blur", sync);
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.removeEventListener("blur", sync);
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
      root.removeAttribute(IDLE_ATTRIBUTE);
    };
  }, []);
}

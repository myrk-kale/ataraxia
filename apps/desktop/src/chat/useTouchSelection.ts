import { useEffect, useRef } from "react";

/** Whether the screen is worked with a finger, which selects text without ever releasing a mouse. */
export function isCoarsePointer(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches === true;
}

/** How long a selection has to hold still before it is taken: the handles move it many times a second. */
const SETTLE_MS = 350;

/** On a touch screen, calls `onSettled` when the text selection changed and came to rest. */
export function useTouchSelection(onSettled: () => void, active = true): void {
  const latest = useRef(onSettled);
  latest.current = onSettled;
  useEffect(() => {
    if (!active || !isCoarsePointer()) return;
    let timer: number | undefined;
    const changed = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => latest.current(), SETTLE_MS);
    };
    document.addEventListener("selectionchange", changed);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("selectionchange", changed);
    };
  }, [active]);
}

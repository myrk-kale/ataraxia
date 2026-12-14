import { useEffect, useRef, useState, type RefObject } from "react";

const THRESHOLD = 64;
const MAX = 110;

/**
 * Pull down at the top of a list to refresh it. Ignored when the list is already scrolled, a dialog
 * is open or `disabled` (a selection is active). Returns how far the list is pulled, for the indicator.
 */
export function usePullToRefresh(scroller: RefObject<HTMLElement | null>, refresh: () => Promise<unknown>, disabled: boolean) {
  const [pull, setPull] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const run = useRef(refresh);
  run.current = refresh;
  const busy = useRef(false);

  useEffect(() => {
    const element = scroller.current;
    if (!element || disabled) return;
    let startY: number | null = null;
    let distance = 0;

    const start = (event: TouchEvent) => {
      const touch = event.touches[0];
      const blocked = element.scrollTop > 0 || busy.current || document.querySelector("dialog[open]") !== null;
      startY = blocked || event.touches.length !== 1 || !touch ? null : touch.clientY;
      distance = 0;
    };
    const move = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (startY === null || !touch) return;
      const raw = touch.clientY - startY;
      if (raw <= 0 || element.scrollTop > 0) {
        if (distance > 0) setPull(0);
        distance = 0;
        return;
      }
      if (event.cancelable) event.preventDefault();
      distance = Math.min(MAX, raw * 0.5);
      setPull(distance);
    };
    const end = () => {
      const pulled = distance;
      startY = null;
      distance = 0;
      if (pulled >= THRESHOLD) {
        busy.current = true;
        setRefreshing(true);
        setPull(THRESHOLD * 0.75);
        if (navigator.userActivation?.hasBeenActive !== false) navigator.vibrate?.(8);
        void run.current().finally(() => {
          busy.current = false;
          setRefreshing(false);
          setPull(0);
        });
      } else {
        setPull(0);
      }
    };

    element.addEventListener("touchstart", start, { passive: true });
    element.addEventListener("touchmove", move, { passive: false });
    element.addEventListener("touchend", end);
    element.addEventListener("touchcancel", end);
    return () => {
      element.removeEventListener("touchstart", start);
      element.removeEventListener("touchmove", move);
      element.removeEventListener("touchend", end);
      element.removeEventListener("touchcancel", end);
    };
  }, [scroller, disabled]);

  return { pull, refreshing, ready: pull >= THRESHOLD };
}

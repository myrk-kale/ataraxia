import { useCallback, useEffect, useRef, useState } from "react";

const MARK = "ataraxiaSelection";

/**
 * Selecting several rows. While it lasts there is one entry in the browser's history, so the phone's
 * Back button leaves the selection instead of the screen; leaving by the interface takes that entry away.
 */
export function useSelection(ids: readonly string[]) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [active, setActive] = useState(false);
  const entry = useRef(false);
  const latest = useRef(ids);
  latest.current = ids;

  const drop = useCallback(() => {
    setActive(false);
    setSelected(new Set());
  }, []);

  /** Starts selecting, with `id` already marked (a long press) or with nothing marked (the Select button). */
  const begin = useCallback((id?: string) => {
    if (!entry.current) {
      history.pushState({ [MARK]: true }, "");
      entry.current = true;
    }
    setActive(true);
    setSelected(new Set(id === undefined ? [] : [id]));
  }, []);

  /** Leaves by the interface (Cancel, Escape, the last row unselected): the history entry goes too. */
  const exit = useCallback(() => {
    if (entry.current) {
      entry.current = false;
      if ((history.state as Record<string, unknown> | null)?.[MARK]) {
        history.back();
      }
    }
    drop();
  }, [drop]);

  const toggle = useCallback(
    (id: string) => {
      const next = new Set(selected);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      if (next.size === 0) {
        exit();
      } else {
        setSelected(next);
      }
    },
    [selected, exit],
  );

  const selectAll = useCallback(() => setSelected(new Set(latest.current)), []);
  const selectNone = useCallback(() => exit(), [exit]);

  useEffect(() => {
    if (!active) return;
    // The phone's Back, or a change of screen: the entry is already gone (or not ours to pop).
    const left = () => {
      entry.current = false;
      drop();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        exit();
      } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a" && !isEditable(event.target)) {
        event.preventDefault();
        selectAll();
      }
    };
    window.addEventListener("popstate", left);
    window.addEventListener("hashchange", left);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("popstate", left);
      window.removeEventListener("hashchange", left);
      window.removeEventListener("keydown", key);
    };
  }, [active, drop, exit, selectAll]);

  // Rows that vanish (a refresh, a hide) leave the selection.
  useEffect(() => {
    if (!active) return;
    const present = new Set(ids);
    const kept = [...selected].filter((id) => present.has(id));
    if (selected.size > 0 && kept.length !== selected.size) {
      if (kept.length === 0) exit();
      else setSelected(new Set(kept));
    }
  }, [ids, active, selected, exit]);

  return { active, selected, begin, toggle, exit, selectAll, selectNone };
}

export function isEditable(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']") !== null;
}

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

export const UNDO_MS = 6000;

type Note = { id: number; message: string; undo?: () => void };

type Snackbars = {
  /** Says what just happened. With `undo`, the person has a few seconds to take it back. */
  show: (message: string, undo?: () => void) => void;
};

const Context = createContext<Snackbars | null>(null);

export function SnackbarProvider({ children, duration = UNDO_MS }: { children: ReactNode; duration?: number }) {
  const [note, setNote] = useState<Note | null>(null);
  const counter = useRef(0);
  const timer = useRef(0);

  const clear = useCallback(() => {
    window.clearTimeout(timer.current);
    setNote(null);
  }, []);

  const arm = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setNote(null), duration);
  }, [duration]);

  const show = useCallback(
    (message: string, undo?: () => void) => {
      counter.current += 1;
      setNote({ id: counter.current, message, undo });
      arm();
    },
    [arm],
  );

  useEffect(() => () => window.clearTimeout(timer.current), []);

  return (
    <Context.Provider value={{ show }}>
      {children}
      <div
        aria-live="polite"
        className="cg-snackbar-region"
        onPointerEnter={() => window.clearTimeout(timer.current)}
        onPointerLeave={() => note && arm()}
      >
        {note ? (
          <div key={note.id} className="cg-snackbar" role="status">
            <span className="min-w-0 flex-1 truncate">{note.message}</span>
            {note.undo ? (
              <button
                type="button"
                className="cg-snackbar-undo"
                onClick={() => {
                  const undo = note.undo;
                  clear();
                  undo?.();
                }}
              >
                Undo
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </Context.Provider>
  );
}

export function useSnackbar(): Snackbars {
  const snackbars = useContext(Context);
  if (!snackbars) throw new Error("useSnackbar needs a SnackbarProvider");
  return snackbars;
}

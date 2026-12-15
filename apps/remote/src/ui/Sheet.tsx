import { useEffect, useRef, type ReactNode } from "react";

/**
 * A modal sheet on a `<dialog>`: the page behind is inert, focus stays inside, Escape closes it and
 * focus goes back to what opened it. Rises from the bottom on a phone, centred on a wide screen.
 */
export function Sheet({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="sheet-title"
      className="cg-sheet"
      onClose={onClose}
      onKeyDown={(event) => {
        // The sheet owns the keyboard: nothing behind it hears these keys.
        event.stopPropagation();
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        }
      }}
      onClick={(event) => event.target === event.currentTarget && onClose()}
    >
      {open ? (
        <div className="cg-sheet-body">
          <div aria-hidden="true" className="cg-sheet-handle" />
          <h2 id="sheet-title" className="text-[19px] font-semibold tracking-[-0.02em] text-ink">
            {title}
          </h2>
          {children}
        </div>
      ) : null}
    </dialog>
  );
}

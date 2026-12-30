import { useEffect, useRef, type ReactNode } from "react";

/**
 * The fullscreen view of a plan or of its Virtual PRs on a phone: the whole screen, on a `<dialog>`
 * (the page behind is inert and Escape closes it). It takes the desktop dialog's place in the
 * components both apps draw.
 */
export function FullDialog({ isOpen, onClose, label, children }: { isOpen: boolean; onClose: () => void; label: string; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (isOpen && !element.open) element.showModal();
    if (!isOpen && element.open) element.close();
  }, [isOpen]);
  return (
    <dialog
      ref={dialog}
      aria-label={label}
      className="cg-full cg-work"
      data-selectable
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {isOpen ? children : null}
    </dialog>
  );
}

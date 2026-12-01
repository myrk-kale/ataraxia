import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "./Button";
import { Tip } from "./Overlay";

export type MenuItem = {
  label: string;
  icon?: ReactNode;
  /** A shortcut or a word that goes with it, at the end of the row. */
  hint?: string;
  /** A count that wants attention (failed, waiting for you); it also shows on the trigger as a dot. */
  attention?: number;
  disabled?: boolean;
  /** A panel this item opens that is open now. */
  pressed?: boolean;
  onSelect: () => void;
};

const ITEM =
  "flex w-full items-center gap-2.5 rounded-cg-md px-2.5 py-2 text-left text-small outline-none hover:bg-cg-tint focus-visible:bg-cg-tint disabled:cursor-not-allowed disabled:opacity-50";

/**
 * An icon button that opens a short list of things to do, for what is wanted now and then and does
 * not earn a place of its own on screen. The list is a native popover, as the pickers are (light
 * dismiss, Esc and focus return come from the platform). A row that wants attention says so with a
 * count, and the button carries a dot, so folding a control away never hides what needs you.
 */
export function Menu({
  label,
  icon,
  groups,
  tip,
}: {
  /** What the button is called. */
  label: string;
  icon: ReactNode;
  /** Rows in groups, a line between groups. Empty groups are left out. */
  groups: readonly (readonly MenuItem[])[];
  tip?: string;
}) {
  const menuId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [box, setBox] = useState({ top: 0, right: 0 });
  const shown = groups.filter((group) => group.length > 0);
  const attention = shown.flat().reduce((sum, item) => sum + (item.attention ?? 0), 0);

  function rows(): HTMLButtonElement[] {
    return Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
  }

  function show() {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) {
      return;
    }
    setBox({ top: rect.bottom + 6, right: Math.max(8, window.innerWidth - rect.right) });
    menuRef.current?.showPopover();
  }

  function close() {
    menuRef.current?.hidePopover();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.stopPropagation();
      close();
      triggerRef.current?.focus();
      return;
    }
    const list = rows();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const move = (index: number) => {
      event.preventDefault();
      list[(index + list.length) % list.length]?.focus();
    };
    if (event.key === "ArrowDown") {
      move(at + 1);
    } else if (event.key === "ArrowUp") {
      move(at - 1);
    } else if (event.key === "Home") {
      move(0);
    } else if (event.key === "End") {
      move(list.length - 1);
    }
  }

  return (
    <>
      <Tip label={tip ?? label}>
        <Button
          ref={triggerRef}
          aria-controls={menuId}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label={attention > 0 ? `${label}, ${attention} need${attention === 1 ? "s" : ""} you` : label}
          className="relative"
          variant="icon"
          onClick={show}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              show();
            }
          }}
        >
          {icon}
          {attention > 0 ? (
            <span aria-hidden="true" className="absolute top-0.5 right-0.5 h-2 w-2 rounded-full border border-cg-panel bg-cg-amber" />
          ) : null}
        </Button>
      </Tip>
      <div
        ref={menuRef}
        aria-label={label}
        className="fixed inset-auto m-0 min-w-[240px] max-w-[320px] rounded-cg-lg border border-cg-line bg-cg-panel p-1.5 text-cg-ink shadow-cg-pop"
        id={menuId}
        popover="auto"
        role="menu"
        style={{ top: box.top, right: box.right }}
        onKeyDown={onKeyDown}
        onToggle={(event) => {
          const isOpen = (event.nativeEvent as ToggleEvent).newState === "open";
          setOpen(isOpen);
          if (isOpen) {
            rows()[0]?.focus();
          }
        }}
      >
        {shown.map((group, index) => (
          <div key={index} className={index > 0 ? "mt-1 border-t border-cg-line pt-1" : ""} role="group">
            {group.map((item) => (
              <button
                key={item.label}
                aria-checked={item.pressed === undefined ? undefined : item.pressed}
                className={ITEM}
                disabled={item.disabled}
                role={item.pressed === undefined ? "menuitem" : "menuitemcheckbox"}
                type="button"
                onClick={() => {
                  close();
                  item.onSelect();
                }}
              >
                <span aria-hidden="true" className="grid w-4 flex-none place-items-center text-cg-muted">
                  {item.icon}
                </span>
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {item.attention ? (
                  <span className="grid h-4 min-w-4 flex-none place-items-center rounded-full bg-cg-amber px-1 text-small leading-none font-semibold text-cg-on-primary">
                    {item.attention}
                  </span>
                ) : null}
                {item.hint ? <span className="flex-none text-cg-muted">{item.hint}</span> : null}
              </button>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}

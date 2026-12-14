import clsx from "clsx";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { isEditable } from "../lib/selection";

export type MenuItem =
  | { kind?: "item"; id: string; label: string; icon?: ReactNode; danger?: boolean; disabled?: boolean; run: () => void }
  | { kind: "separator"; id: string };

/** What an element with `data-menu="kind:id"` offers: its menu, and optionally what a long press does instead of opening it. */
export type MenuSource = {
  items: (id: string) => MenuItem[];
  /** Returns true when the long press was used (a list entering its selection mode). */
  longPress?: (id: string) => boolean;
};

type Opened = { items: MenuItem[]; x: number; y: number; sheet: boolean; title?: string };

type Menus = {
  register: (kind: string, source: MenuSource) => () => void;
  /** Opens a menu by hand, from a button: near the button with a pointer, as a sheet on a touch screen. */
  openFrom: (anchor: HTMLElement, items: MenuItem[], title?: string) => void;
};

const Context = createContext<Menus | null>(null);

export const LONG_PRESS_MS = 450;
export const LONG_PRESS_SLOP = 10;
/** Text and controls keep the system's own behaviour: a long press there selects text or does what the control does. */
const LEAVE_ALONE = "[data-selectable], input, textarea, select, [contenteditable=''], [contenteditable='true']";
const CONTROLS = "button, a[href], summary, [role='button'], [role='tab'], [role='menuitem'], [role='option']";

function split(value: string): [string, string] {
  const at = value.indexOf(":");
  return at < 0 ? [value, ""] : [value.slice(0, at), value.slice(at + 1)];
}

function haptic() {
  try {
    // Browsers refuse to vibrate before the person has touched the page, and log a warning for it.
    if (navigator.userActivation?.hasBeenActive !== false) navigator.vibrate?.(12);
  } catch {
    // No vibration motor, or the browser forbids it.
  }
}

export function MenuProvider({ children, enabled = true }: { children: ReactNode; enabled?: boolean }) {
  const sources = useRef(new Map<string, MenuSource>());
  const [opened, setOpened] = useState<Opened | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const origin = useRef<HTMLElement | null>(null);

  const show = useCallback((next: Opened) => {
    origin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpened(next);
  }, []);

  const menus = useRef<Menus>({
    register(kind, source) {
      sources.current.set(kind, source);
      return () => {
        if (sources.current.get(kind) === source) sources.current.delete(kind);
      };
    },
    openFrom(anchor, items, title) {
      const box = anchor.getBoundingClientRect();
      show({ items, x: box.right, y: box.bottom + 4, sheet: matchMedia("(pointer: coarse)").matches, title });
    },
  }).current;

  useEffect(() => {
    if (!enabled) return;
    let pointer: string = "mouse";
    let swallowClick = false;
    let swallowTimer = 0;
    let press: { timer: number; x: number; y: number; target: Element } | null = null;
    let keyboardAt = -Infinity;

    const itemsFor = (target: Element | null): MenuItem[] => {
      const holder = target?.closest<HTMLElement>("[data-menu]");
      if (holder?.dataset.menu) {
        const [kind, id] = split(holder.dataset.menu);
        const own = sources.current.get(kind)?.items(id);
        if (own && own.length > 0) return own;
      }
      return sources.current.get("app")?.items("") ?? [];
    };

    const cancelPress = () => {
      if (press) {
        window.clearTimeout(press.timer);
        press = null;
      }
    };

    const fire = (target: Element) => {
      press = null;
      const holder = target.closest<HTMLElement>("[data-menu]");
      if (!holder && target.closest(CONTROLS)) return;
      const [kind, id] = holder?.dataset.menu ? split(holder.dataset.menu) : ["app", ""];
      const source = sources.current.get(kind);
      const used = source?.longPress?.(id) ?? false;
      if (!used) {
        const items = itemsFor(target);
        if (items.length === 0) return;
        show({ items, x: 0, y: 0, sheet: true });
      }
      haptic();
      swallowClick = true;
    };

    const onPointerDown = (event: PointerEvent) => {
      pointer = event.pointerType;
      cancelPress();
      if (event.pointerType === "mouse" || !event.isPrimary) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target || target.closest(LEAVE_ALONE) || target.closest("dialog[open]")) return;
      const timer = window.setTimeout(() => press && fire(press.target), LONG_PRESS_MS);
      press = { timer, x: event.clientX, y: event.clientY, target };
    };
    const onPointerMove = (event: PointerEvent) => {
      if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > LONG_PRESS_SLOP) cancelPress();
    };
    const onPointerEnd = () => {
      cancelPress();
      window.clearTimeout(swallowTimer);
      swallowTimer = window.setTimeout(() => (swallowClick = false), 400);
    };
    const onClick = (event: MouseEvent) => {
      if (swallowClick) {
        swallowClick = false;
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) keyboardAt = performance.now();
    };

    const onContextMenu = (event: MouseEvent) => {
      if (event.defaultPrevented || !(event.target instanceof Element)) return;
      const target = event.target;
      if (isEditable(target)) return;
      const selection = getSelection();
      if (selection && !selection.isCollapsed && selection.toString().trim() !== "") return;
      if (pointer !== "mouse") {
        // Android sends this after a long press, and ours has fired already (or the press was on text or a control):
        // from a finger it never opens a second menu, and never the browser's.
        if (!target.closest("[data-selectable]")) event.preventDefault();
        return;
      }
      const items = itemsFor(target);
      event.preventDefault();
      if (items.length === 0) return;
      if (performance.now() - keyboardAt < 300) {
        const box = target.getBoundingClientRect();
        show({ items, x: box.left + Math.min(box.width, 24), y: box.bottom, sheet: false });
      } else {
        show({ items, x: event.clientX, y: event.clientY, sheet: false });
      }
    };

    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointermove", onPointerMove, true);
    document.addEventListener("pointerup", onPointerEnd, true);
    document.addEventListener("pointercancel", onPointerEnd, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("contextmenu", onContextMenu);
    return () => {
      cancelPress();
      window.clearTimeout(swallowTimer);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointermove", onPointerMove, true);
      document.removeEventListener("pointerup", onPointerEnd, true);
      document.removeEventListener("pointercancel", onPointerEnd, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("contextmenu", onContextMenu);
    };
  }, [enabled, show]);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!opened || !element) return;
    if (!element.open) element.showModal();
    if (!opened.sheet) {
      const box = element.getBoundingClientRect();
      const margin = 8;
      const left = Math.max(margin, Math.min(opened.x, window.innerWidth - box.width - margin));
      const top = Math.max(margin, Math.min(opened.y, window.innerHeight - box.height - margin));
      element.style.left = `${left}px`;
      element.style.top = `${top}px`;
    }
    // A keyboard or a mouse starts on the first item; a finger starts on the sheet itself, so nothing looks pressed.
    if (opened.sheet) element.focus();
    else element.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
  }, [opened]);

  const close = useCallback(() => dialog.current?.close(), []);

  function onClosed() {
    setOpened(null);
    const back = origin.current;
    origin.current = null;
    if (back?.isConnected) back.focus({ preventScroll: true });
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLDialogElement>) {
    // The menu owns the keyboard: nothing behind it, such as a screen's shortcuts, hears these keys.
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)')];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const move = (to: number) => {
      event.preventDefault();
      items[(to + items.length) % items.length]?.focus();
    };
    if (event.key === "ArrowDown" || (event.key === "Tab" && !event.shiftKey)) move(at + 1);
    else if (event.key === "ArrowUp" || (event.key === "Tab" && event.shiftKey)) move(at < 0 ? -1 : at - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(-1);
  }

  return (
    <Context.Provider value={menus}>
      {children}
      <dialog
        ref={dialog}
        role="menu"
        tabIndex={-1}
        aria-label={opened?.title ?? "Menu"}
        className={clsx("cg-menu", opened?.sheet ? "cg-menu-sheet" : "cg-menu-pop")}
        onClose={onClosed}
        onKeyDown={onKeyDown}
        onClick={(event) => event.target === event.currentTarget && close()}
        onContextMenu={(event) => event.preventDefault()}
      >
        {opened ? (
          <div className="cg-menu-body">
            {opened.sheet ? <div aria-hidden="true" className="cg-sheet-handle" /> : null}
            {opened.sheet && opened.title ? <p className="cg-menu-title">{opened.title}</p> : null}
            {opened.items.map((item) =>
              item.kind === "separator" ? (
                <div key={item.id} role="separator" className="cg-menu-separator" />
              ) : (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  disabled={item.disabled}
                  className={clsx("cg-menu-item", item.danger && "cg-menu-danger")}
                  onClick={() => {
                    close();
                    queueMicrotask(item.run);
                  }}
                >
                  {item.icon ? <span aria-hidden="true" className="cg-menu-icon">{item.icon}</span> : null}
                  {item.label}
                </button>
              ),
            )}
            {opened.sheet ? (
              <button type="button" role="menuitem" className="cg-menu-item cg-menu-cancel" onClick={close}>
                Cancel
              </button>
            ) : null}
          </div>
        ) : null}
      </dialog>
    </Context.Provider>
  );
}

export function useMenus(): Menus {
  const menus = useContext(Context);
  if (!menus) throw new Error("useMenus needs a MenuProvider");
  return menus;
}

/** Offers a kind of menu to the elements marked `data-menu="kind:id"`. */
export function useMenuSource(kind: string, source: MenuSource): void {
  const menus = useMenus();
  const latest = useRef(source);
  latest.current = source;
  useEffect(
    () =>
      menus.register(kind, {
        items: (id) => latest.current.items(id),
        longPress: (id) => latest.current.longPress?.(id) ?? false,
      }),
    [menus, kind],
  );
}

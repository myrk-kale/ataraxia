import type { ShortcutAction } from "./shortcuts";

/**
 * What the right-click menu offers. The webview's own menu (Reload, Inspect, Look Up…) is not
 * the app's, so the app answers the click itself: the editing actions where text is typed, Copy
 * where text is selected, and what a link, a picture or the terminal can be asked.
 */

/** One line of the menu. The predefined ones are done by the system on whatever has the focus. */
export type MenuEntry =
  | { type: "predefined"; item: "Undo" | "Redo" | "Cut" | "Copy" | "Paste" | "SelectAll" }
  | { type: "separator" }
  | {
      type: "action";
      text: string;
      enabled?: boolean;
      /** The key chord that does the same, shown at the right of the line as the system draws it (`CmdOrCtrl+Shift+K`). */
      accelerator?: string;
      run: () => void | Promise<void>;
    }
  | { type: "submenu"; text: string; items: MenuEntry[] };

/** What the entries need to do their work, so they can be tried without a window. */
export type MenuTools = {
  /** The text selected on the page (not inside a text field). */
  selection: string;
  copyText: (text: string) => Promise<void>;
  copyImage: (image: HTMLImageElement) => Promise<void>;
  openLink: (href: string) => void;
  /** Does what a keyboard shortcut does; absent where the app cannot be asked (the entries are left out). */
  run?: (action: ShortcutAction) => void;
  /** Shows the open repository, or a path inside it, in the file manager; absent when no repository is open. */
  reveal?: {
    label: string;
    project: () => void | Promise<void>;
    path: (relative: string) => void | Promise<void>;
  };
};

/** The text selected in a terminal, asked of the terminal that draws it. */
const terminals = new WeakMap<Element, () => string>();

/** A terminal says how to read its selection (it is drawn, so the page does not know it). */
export function registerTerminalSelection(host: Element, read: () => string): () => void {
  terminals.set(host, read);
  return () => terminals.delete(host);
}

const TEXT_INPUTS = new Set(["text", "search", "url", "tel", "email", "password", "number", ""]);

/** The text field the click is in, when it can be typed in. */
function writableField(element: Element): HTMLElement | null {
  const field = element.closest<HTMLElement>("input, textarea, [contenteditable]");
  if (!field) {
    return null;
  }
  if (field instanceof HTMLInputElement) {
    return TEXT_INPUTS.has(field.type) && !field.readOnly && !field.disabled ? field : null;
  }
  if (field instanceof HTMLTextAreaElement) {
    return !field.readOnly && !field.disabled ? field : null;
  }
  // `isContentEditable` is not there everywhere; the attribute says the same.
  const attribute = field.getAttribute("contenteditable");
  return field.isContentEditable || ["", "true", "plaintext-only"].includes(attribute ?? "false")
    ? field
    : null;
}

const EDITING: MenuEntry[] = [
  { type: "predefined", item: "Undo" },
  { type: "predefined", item: "Redo" },
  { type: "separator" },
  { type: "predefined", item: "Cut" },
  { type: "predefined", item: "Copy" },
  { type: "predefined", item: "Paste" },
  { type: "separator" },
  { type: "predefined", item: "SelectAll" },
];

/** Joins groups of entries with a line between them, leaving out the empty ones. */
function grouped(groups: MenuEntry[][]): MenuEntry[] {
  return groups
    .filter((group) => group.length > 0)
    .flatMap((group, index) => (index === 0 ? group : [{ type: "separator" as const }, ...group]));
}

const REVEAL_ACCELERATOR = "CmdOrCtrl+Shift+O";

/** The folder of the repository, with the chord that opens it. */
function revealProjectEntry(reveal: NonNullable<MenuTools["reveal"]>): MenuEntry {
  return {
    type: "action",
    text: `${reveal.label}: project folder`,
    accelerator: REVEAL_ACCELERATOR,
    run: reveal.project,
  };
}

/** One line that does what a shortcut does, with the chord shown. */
function shortcutEntry(
  tools: MenuTools,
  text: string,
  accelerator: string,
  action: ShortcutAction,
): MenuEntry[] {
  const { run } = tools;
  return run ? [{ type: "action", text, accelerator, run: () => run(action) }] : [];
}

/**
 * What the chat adds to its menu: select all, the questions to ask (BTW), the search and the
 * branch, the panels and spaces, and the window and the folder. Each line shows the chord the
 * keyboard has for it.
 */
function chatEntries(tools: MenuTools): MenuEntry[] {
  const ask = [
    ...shortcutEntry(tools, "Ask BTW…", "CmdOrCtrl+K", { type: "btw", private: false }),
    ...shortcutEntry(tools, "Ask BTW, Private…", "CmdOrCtrl+Shift+K", { type: "btw", private: true }),
    ...shortcutEntry(tools, "Search…", "CmdOrCtrl+B", { type: "search" }),
    ...shortcutEntry(tools, "Go to Branch…", "CmdOrCtrl+Shift+B", { type: "branch" }),
  ];
  const panels = [
    ...shortcutEntry(tools, "Tasks", "CmdOrCtrl+T", { type: "tasks" }),
    ...shortcutEntry(tools, "Memory Graph", "CmdOrCtrl+Shift+G", { type: "memory" }),
    ...shortcutEntry(tools, "Artifacts", "Shift+A", { type: "artifacts" }),
    ...shortcutEntry(tools, "Terminal", "Ctrl+`", { type: "terminal" }),
    ...shortcutEntry(tools, "Browser", "CmdOrCtrl+Shift+L", { type: "browser" }),
    ...shortcutEntry(tools, "Workbench", "CmdOrCtrl+Shift+E", { type: "workbench" }),
  ];
  const app = [
    ...(tools.reveal ? [revealProjectEntry(tools.reveal)] : []),
    ...shortcutEntry(tools, "New Window", "CmdOrCtrl+Shift+N", { type: "new-window" }),
    ...shortcutEntry(tools, "Previous Workspace", "Alt+W", { type: "previous-workspace" }),
    ...shortcutEntry(tools, "Keyboard Shortcuts", "Shift+/", { type: "legend" }),
  ];
  return grouped([
    ask,
    panels.length > 0 ? [{ type: "submenu", text: "Panels", items: panels }] : [],
    app,
  ]);
}

/**
 * What the code space adds to its menu: the repository's folder, and the file under the pointer
 * too (a row that says which one in `data-reveal-path`).
 */
function codeEntries(element: Element, tools: MenuTools): MenuEntry[] {
  const { reveal } = tools;
  if (!reveal) {
    return [];
  }
  const file = element.closest("[data-reveal-path]")?.getAttribute("data-reveal-path");
  return [
    ...(file ? [{ type: "action" as const, text: `${reveal.label}: this file`, run: () => reveal.path(file) }] : []),
    revealProjectEntry(reveal),
  ];
}

/** What the space under the pointer adds to the menu. */
function spaceEntries(element: Element, tools: MenuTools): MenuEntry[] {
  if (element.closest("[data-space='code']")) {
    return codeEntries(element, tools);
  }
  if (element.closest("[data-space='chat']")) {
    return chatEntries(tools);
  }
  return [];
}

/**
 * The menu for a right-click on `target`. `null` leaves the click to whatever is there (the code
 * editor has a menu of its own); an empty list means there is nothing to offer, and nothing is
 * shown.
 */
export function menuFor(target: EventTarget | null, tools: MenuTools): MenuEntry[] | null {
  const element = target instanceof Element ? target : ((target as Node | null)?.parentElement ?? null);
  if (!element || element.closest(".monaco-editor")) {
    return null;
  }

  const terminal = element.closest(".xterm");
  if (terminal) {
    const host = terminal.parentElement;
    const read = (host && terminals.get(host)) || terminals.get(terminal);
    const selected = read?.() ?? "";
    return [
      {
        type: "action",
        text: "Copy",
        enabled: selected !== "",
        run: () => tools.copyText(selected),
      },
      { type: "predefined", item: "Paste" },
    ];
  }

  const reveal = spaceEntries(element, tools);

  if (writableField(element)) {
    return grouped([EDITING, reveal]);
  }

  const copy: MenuEntry[] =
    tools.selection.trim() !== "" ? [{ type: "predefined", item: "Copy" }] : [];

  const anchor = element.closest("a[href]");
  const href = anchor?.getAttribute("href") ?? "";
  const link: MenuEntry[] = /^https?:\/\//i.test(href)
    ? [
        { type: "action", text: "Open Link", run: () => tools.openLink(href) },
        { type: "action", text: "Copy Link Address", run: () => tools.copyText(href) },
      ]
    : [];

  const image = element.closest("img");
  const picture: MenuEntry[] = image
    ? [{ type: "action", text: "Copy Image", run: () => tools.copyImage(image) }]
    : [];

  return grouped([copy, link, picture, reveal]);
}

// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type MenuEntry, type MenuTools, menuFor, registerTerminalSelection } from "./contextMenu";

function tools(selection = "") {
  return {
    selection,
    copyText: vi.fn<MenuTools["copyText"]>().mockResolvedValue(undefined),
    copyImage: vi.fn<MenuTools["copyImage"]>().mockResolvedValue(undefined),
    openLink: vi.fn<MenuTools["openLink"]>(),
  } satisfies MenuTools;
}

function place(html: string): HTMLElement {
  document.body.innerHTML = `<div id="host">${html}</div>`;
  return document.getElementById("host")!;
}

const names = (entries: MenuEntry[] | null) =>
  (entries ?? []).map((entry) =>
    entry.type === "predefined" ? entry.item : entry.type === "separator" ? "-" : entry.text,
  );

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("the right-click menu", () => {
  it("offers the editing actions in a text field", () => {
    place("<textarea id='t'></textarea>");
    expect(names(menuFor(document.getElementById("t"), tools()))).toEqual([
      "Undo",
      "Redo",
      "-",
      "Cut",
      "Copy",
      "Paste",
      "-",
      "SelectAll",
    ]);
    place("<input id='i' type='text'>");
    expect(menuFor(document.getElementById("i"), tools())).toHaveLength(8);
    place("<div id='c' contenteditable='true'>x</div>");
    expect(menuFor(document.getElementById("c"), tools())).toHaveLength(8);
  });

  it("does not offer to cut or paste where nothing can be typed", () => {
    place("<textarea id='t' readonly></textarea>");
    expect(menuFor(document.getElementById("t"), tools())).toEqual([]);
    expect(names(menuFor(document.getElementById("t"), tools("some words")))).toEqual(["Copy"]);
    place("<input id='b' type='checkbox'>");
    expect(menuFor(document.getElementById("b"), tools())).toEqual([]);
    place("<input id='d' type='text' disabled>");
    expect(menuFor(document.getElementById("d"), tools())).toEqual([]);
  });

  it("offers Copy for selected text on the page, and nothing without a selection", () => {
    place("<p id='p'>words in a message</p>");
    expect(names(menuFor(document.getElementById("p"), tools("words")))).toEqual(["Copy"]);
    expect(menuFor(document.getElementById("p"), tools(""))).toEqual([]);
    expect(menuFor(document.getElementById("p"), tools("   "))).toEqual([]);
  });

  it("takes a click on a piece of text for a click on the element around it", () => {
    place("<p id='p'>words</p>");
    const text = document.getElementById("p")!.firstChild;
    expect(names(menuFor(text, tools("words")))).toEqual(["Copy"]);
  });

  it("offers to open and copy a web link, and to copy the selection above them", () => {
    place("<a id='a' href='https://example.com/x'>link</a>");
    const entries = menuFor(document.getElementById("a"), tools("link"));
    expect(names(entries)).toEqual(["Copy", "-", "Open Link", "Copy Link Address"]);
    expect(names(menuFor(document.getElementById("a"), tools()))).toEqual([
      "Open Link",
      "Copy Link Address",
    ]);
  });

  it("runs the link actions with the address", async () => {
    place("<a id='a' href='https://example.com/x'><b id='in'>link</b></a>");
    const t = tools();
    const entries = menuFor(document.getElementById("in"), t) as MenuEntry[];
    const run = (text: string) =>
      (entries.find((entry) => entry.type === "action" && entry.text === text) as {
        run: () => void;
      }).run();
    run("Open Link");
    expect(t.openLink).toHaveBeenCalledWith("https://example.com/x");
    run("Copy Link Address");
    expect(t.copyText).toHaveBeenCalledWith("https://example.com/x");
  });

  it("leaves out a link that is not a web address", () => {
    place("<a id='a' href='javascript:alert(1)'>x</a><a id='f' href='file:///etc/passwd'>y</a>");
    expect(menuFor(document.getElementById("a"), tools())).toEqual([]);
    expect(menuFor(document.getElementById("f"), tools())).toEqual([]);
  });

  it("offers to copy a picture", () => {
    place("<img id='im' src='data:image/png;base64,AAAA' alt=''>");
    const t = tools();
    const entries = menuFor(document.getElementById("im"), t) as MenuEntry[];
    expect(names(entries)).toEqual(["Copy Image"]);
    (entries[0] as { run: () => void }).run();
    expect(t.copyImage).toHaveBeenCalledWith(document.getElementById("im"));
  });

  it("leaves the code editor to its own menu", () => {
    place("<div class='monaco-editor'><span id='m'>code</span></div>");
    expect(menuFor(document.getElementById("m"), tools("code"))).toBeNull();
  });

  it("offers Copy and Paste in the terminal, reading the selection from the terminal", async () => {
    place("<div id='term'><div class='xterm'><canvas id='c'></canvas></div></div>");
    let selected = "";
    const forget = registerTerminalSelection(document.getElementById("term")!, () => selected);
    const t = tools();

    let entries = menuFor(document.getElementById("c"), t) as MenuEntry[];
    expect(names(entries)).toEqual(["Copy", "Paste"]);
    expect((entries[0] as { enabled?: boolean }).enabled).toBe(false);

    selected = "ls -la";
    entries = menuFor(document.getElementById("c"), t) as MenuEntry[];
    expect((entries[0] as { enabled?: boolean }).enabled).toBe(true);
    await (entries[0] as { run: () => Promise<void> }).run();
    expect(t.copyText).toHaveBeenCalledWith("ls -la");

    forget();
    entries = menuFor(document.getElementById("c"), t) as MenuEntry[];
    expect((entries[0] as { enabled?: boolean }).enabled).toBe(false);
  });

  it("offers nothing on a click with no target", () => {
    expect(menuFor(null, tools())).toBeNull();
  });

  describe("showing the repository in the file manager", () => {
    function withReveal(html: string, id: string, selection = "") {
      place(html);
      const reveal = {
        label: "Reveal in Finder",
        project: vi.fn<() => void>(),
        path: vi.fn<(relative: string) => void>(),
      };
      const entries = menuFor(document.getElementById(id), { ...tools(selection), reveal });
      return { entries, reveal };
    }

    it("offers the project folder in the chat, also over the message field", () => {
      const over = withReveal("<div data-space='chat'><p id='t'>hello</p></div>", "t");
      expect(names(over.entries)).toEqual(["Reveal in Finder: project folder"]);
      const field = withReveal("<div data-space='chat'><textarea id='t'></textarea></div>", "t");
      expect(names(field.entries).slice(-2)).toEqual(["-", "Reveal in Finder: project folder"]);
    });

    it("offers the file under the pointer and the project folder in the code space", () => {
      const { entries, reveal } = withReveal(
        "<div data-space='code'><ul><li data-reveal-path='src/a.ts'><button id='r'>a</button></li></ul></div>",
        "r",
      );
      expect(names(entries)).toEqual(["Reveal in Finder: this file", "Reveal in Finder: project folder"]);
      for (const entry of entries ?? []) {
        if (entry.type === "action") {
          void entry.run();
        }
      }
      expect(reveal.path).toHaveBeenCalledWith("src/a.ts");
      expect(reveal.project).toHaveBeenCalledOnce();
    });

    it("offers only the project folder in the code space away from a file row", () => {
      const { entries } = withReveal("<div data-space='code'><p id='t'>x</p></div>", "t");
      expect(names(entries)).toEqual(["Reveal in Finder: project folder"]);
    });

    it("offers nothing elsewhere, or when no repository is open", () => {
      expect(names(withReveal("<div data-space='flow'><p id='t'>x</p></div>", "t").entries)).toEqual([]);
      place("<div data-space='chat'><p id='t'>x</p></div>");
      expect(names(menuFor(document.getElementById("t"), tools()))).toEqual([]);
    });
  });

  describe("the chat's own entries", () => {
    function inChat(run = vi.fn<NonNullable<MenuTools["run"]>>()) {
      place("<div data-space='chat'><p id='t'>hello</p></div>");
      const entries = menuFor(document.getElementById("t"), { ...tools(), run }) as MenuEntry[];
      return { entries, run };
    }

    const actions = (entries: MenuEntry[]): Extract<MenuEntry, { type: "action" }>[] =>
      entries.flatMap((entry) =>
        entry.type === "action" ? [entry] : entry.type === "submenu" ? actions(entry.items) : [],
      );

    it("offers what the app can do, each with the chord the keyboard has for it", () => {
      const { entries } = inChat();
      expect(names(entries)).toEqual([
        "Ask BTW…",
        "Ask BTW, Private…",
        "Search…",
        "Go to Branch…",
        "-",
        "Panels",
        "-",
        "New Window",
        "Previous Workspace",
        "Keyboard Shortcuts",
      ]);
      const chords = Object.fromEntries(actions(entries).map((entry) => [entry.text, entry.accelerator]));
      expect(chords["Ask BTW…"]).toBe("CmdOrCtrl+K");
      expect(chords["Ask BTW, Private…"]).toBe("CmdOrCtrl+Shift+K");
      expect(chords["Terminal"]).toBe("Ctrl+`");
      expect(chords["New Window"]).toBe("CmdOrCtrl+Shift+N");
    });

    it("asks the app for the same action the chord would", () => {
      const { entries, run } = inChat();
      for (const entry of actions(entries)) {
        void entry.run();
      }
      expect(run).toHaveBeenCalledWith({ type: "btw", private: true });
      expect(run).toHaveBeenCalledWith({ type: "terminal" });
      expect(run).toHaveBeenCalledWith({ type: "legend" });
    });

    it("keeps the chord on the folder entry", () => {
      place("<div data-space='chat'><p id='t'>hello</p></div>");
      const reveal = { label: "Reveal in Finder", project: vi.fn<() => void>(), path: vi.fn<(r: string) => void>() };
      const entries = menuFor(document.getElementById("t"), { ...tools(), reveal }) as MenuEntry[];
      const folder = actions(entries).find((entry) => entry.text === "Reveal in Finder: project folder");
      expect(folder?.accelerator).toBe("CmdOrCtrl+Shift+O");
    });
  });
});

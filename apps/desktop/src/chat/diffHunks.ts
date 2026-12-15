/** One line of a hunk, with its number on each side where it has one. */
export type DiffLine = {
  kind: "context" | "add" | "del";
  text: string;
  oldNo: number | null;
  newNo: number | null;
};

export type DiffHunk = {
  /** The `@@ -a,b +c,d @@` line, with what git names as the place. */
  header: string;
  oldStart: number;
  newStart: number;
  lines: DiffLine[];
};

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** The hunks of one file's unified diff. What comes before the first `@@` (the file header) is dropped. */
export function parseUnifiedDiff(diff: string): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  let current: DiffHunk | null = null;
  let oldNo = 0;
  let newNo = 0;
  for (const line of diff.split("\n")) {
    const start = HUNK.exec(line);
    if (start) {
      oldNo = Number(start[1]);
      newNo = Number(start[2]);
      current = { header: line, oldStart: oldNo, newStart: newNo, lines: [] };
      hunks.push(current);
      continue;
    }
    if (!current) continue;
    const mark = line[0];
    if (mark === "+") {
      current.lines.push({ kind: "add", text: line.slice(1), oldNo: null, newNo: newNo++ });
    } else if (mark === "-") {
      current.lines.push({ kind: "del", text: line.slice(1), oldNo: oldNo++, newNo: null });
    } else if (mark === " ") {
      current.lines.push({ kind: "context", text: line.slice(1), oldNo: oldNo++, newNo: newNo++ });
    }
    // `\ No newline at end of file`, a blank last line and git's own notes carry no content.
  }
  return hunks;
}

/** One row of the side-by-side view: what was there, and what is there now. */
export type SideRow = {
  left: { no: number; text: string; kind: "del" | "context" } | null;
  right: { no: number; text: string; kind: "add" | "context" } | null;
};

/**
 * A hunk laid out in two columns. A run of removed lines faces the run of added lines that
 * replaced it, line by line; a run with no partner faces an empty cell.
 */
export function sideBySide(hunk: DiffHunk): SideRow[] {
  const rows: SideRow[] = [];
  let removed: DiffLine[] = [];
  let added: DiffLine[] = [];
  const flush = () => {
    const height = Math.max(removed.length, added.length);
    for (let at = 0; at < height; at += 1) {
      const left = removed[at];
      const right = added[at];
      rows.push({
        left: left ? { no: left.oldNo ?? 0, text: left.text, kind: "del" } : null,
        right: right ? { no: right.newNo ?? 0, text: right.text, kind: "add" } : null,
      });
    }
    removed = [];
    added = [];
  };
  for (const line of hunk.lines) {
    if (line.kind === "del") {
      if (added.length > 0) flush();
      removed.push(line);
    } else if (line.kind === "add") {
      added.push(line);
    } else {
      flush();
      rows.push({
        left: { no: line.oldNo ?? 0, text: line.text, kind: "context" },
        right: { no: line.newNo ?? 0, text: line.text, kind: "context" },
      });
    }
  }
  flush();
  return rows;
}

/** How many rows the hunks take side by side. */
export function rowCount(hunks: readonly DiffHunk[]): number {
  return hunks.reduce((total, hunk) => total + sideBySide(hunk).length, 0);
}

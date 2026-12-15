import { describe, expect, it } from "vitest";
import { parseUnifiedDiff, rowCount, sideBySide } from "./diffHunks";

const DIFF = [
  "diff --git a/a.txt b/a.txt",
  "index 111..222 100644",
  "--- a/a.txt",
  "+++ b/a.txt",
  "@@ -1,4 +1,5 @@ fn main",
  " one",
  "-two",
  "-three",
  "+TWO",
  "+THREE",
  "+THREE AND A HALF",
  " four",
  "@@ -20,2 +21,2 @@",
  " twenty",
  "-old tail",
  "+new tail",
  "\\ No newline at end of file",
  "",
].join("\n");

describe("parseUnifiedDiff", () => {
  it("drops the file header and numbers the lines of each hunk on both sides", () => {
    const hunks = parseUnifiedDiff(DIFF);
    expect(hunks.map((hunk) => hunk.header)).toEqual(["@@ -1,4 +1,5 @@ fn main", "@@ -20,2 +21,2 @@"]);
    expect(hunks[0].lines[1]).toEqual({ kind: "del", text: "two", oldNo: 2, newNo: null });
    expect(hunks[0].lines[3]).toEqual({ kind: "add", text: "TWO", oldNo: null, newNo: 2 });
    expect(hunks[0].lines.at(-1)).toEqual({ kind: "context", text: "four", oldNo: 4, newNo: 5 });
    expect(hunks[1].lines.map((line) => line.kind)).toEqual(["context", "del", "add"]);
  });

  it("keeps a removed line that starts with dashes inside the hunk", () => {
    const hunks = parseUnifiedDiff("@@ -1,2 +1,1 @@\n ---\n--- not a header\n");
    expect(hunks[0].lines[1]).toMatchObject({ kind: "del", text: "-- not a header" });
  });

  it("has no hunks for an empty diff", () => {
    expect(parseUnifiedDiff("")).toEqual([]);
  });
});

describe("sideBySide", () => {
  it("faces a run of removed lines with the run that replaced it, and pads the shorter side", () => {
    const [first] = parseUnifiedDiff(DIFF);
    const rows = sideBySide(first);
    expect(rows).toHaveLength(5);
    expect(rows[0]).toMatchObject({ left: { kind: "context", text: "one" }, right: { kind: "context", text: "one" } });
    expect(rows[1]).toMatchObject({ left: { kind: "del", no: 2, text: "two" }, right: { kind: "add", no: 2, text: "TWO" } });
    expect(rows[2]).toMatchObject({ left: { text: "three" }, right: { text: "THREE" } });
    expect(rows[3]).toMatchObject({ left: null, right: { kind: "add", text: "THREE AND A HALF" } });
  });

  it("shows an added file with nothing on the left", () => {
    const rows = sideBySide(parseUnifiedDiff("@@ -0,0 +1,2 @@\n+a\n+b\n")[0]);
    expect(rows.map((row) => row.left)).toEqual([null, null]);
    expect(rows.map((row) => row.right?.text)).toEqual(["a", "b"]);
  });

  it("counts the rows of all the hunks", () => {
    expect(rowCount(parseUnifiedDiff(DIFF))).toBe(7);
  });
});

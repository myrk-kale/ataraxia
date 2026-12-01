import { TriangleAlert } from "lucide-react";
import type { FileRow, MemberView } from "../lib/workbench";
import { plural, rangesText, splitPath } from "./model";

function severityWord(row: FileRow): string {
  if (row.generated) {
    return "Lockfile: regenerated when the work is joined";
  }
  if (row.destructive) {
    return "One deleted it, or it is binary: git cannot merge it";
  }
  return row.severity === "collision" ? "The same lines" : "Other lines of the file";
}

/**
 * Files more than one worker changed, read from git and not from what the agents say. It stays
 * shut until asked: what matters here is the one line, and that the same lines are worth a look.
 */
export function Overlaps({ rows, members }: { rows: readonly FileRow[]; members: readonly MemberView[] }) {
  if (rows.length === 0) {
    return null;
  }
  const collisions = rows.filter((row) => row.severity === "collision").length;
  const name = (sessionId: string) => members.find((member) => member.sessionId === sessionId)?.title ?? "another chat";
  return (
    <details className="flex-none border-b border-cg-line px-4 py-2 text-small">
      <summary className="flex cursor-pointer items-center gap-2 text-cg-muted-strong">
        <TriangleAlert aria-hidden="true" className={`flex-none ${collisions > 0 ? "text-cg-amber-text" : "text-cg-muted"}`} size={13} />
        <span>
          {plural(rows.length, "file")} changed by more than one agent
          {collisions > 0 ? `, ${collisions} on the same lines` : ""}
        </span>
      </summary>
      <ul className="mt-2 flex max-h-[28vh] flex-col gap-1.5 overflow-y-auto">
        {rows.map((row) => {
          const { folder, name: file } = splitPath(row.path);
          return (
            <li key={`${row.repositoryId}:${row.path}`} className="rounded-cg-sm bg-cg-tint px-2.5 py-1.5">
              <p className="truncate font-mono text-cg-ink" title={row.path}>
                <span className="text-cg-muted">{folder}</span>
                {file}
              </p>
              <p className="text-cg-muted-strong">{severityWord(row)}</p>
              <p className="text-cg-muted">
                {row.touchers
                  .map((toucher) => `${name(toucher.sessionId)}${toucher.ranges.length > 0 ? ` (lines ${rangesText(toucher.ranges)})` : ""}`)
                  .join(" · ")}
              </p>
            </li>
          );
        })}
      </ul>
    </details>
  );
}

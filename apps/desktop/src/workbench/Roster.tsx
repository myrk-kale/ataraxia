import { GitBranch, MessageSquare } from "lucide-react";
import type { MemberView } from "../lib/workbench";
import { Button } from "../ui/Button";
import { Chip } from "../ui/Chip";
import { Avatar, Status } from "./Avatar";
import { plural, tintOf } from "./model";

/**
 * Who is on the run, one card each: what it is doing, which branch it works on and how much it has
 * changed. The chat of each is one press away: that is where the developer approves what an agent
 * asks permission for, which the workbench itself cannot do.
 */
export function Roster({ members, onOpenChat }: { members: readonly MemberView[]; onOpenChat: (sessionId: string) => void }) {
  return (
    <ul aria-label="Agents on the run" className="flex flex-none gap-2 overflow-x-auto border-b border-cg-line px-4 py-2.5">
      {members.map((member) => (
        <li key={member.sessionId} className="flex min-w-[210px] max-w-[280px] flex-1 flex-col gap-1.5 rounded-cg-md border border-cg-line px-3 py-2">
          <div className="flex items-center gap-2">
            <Avatar name={member.title} size={24} tint={tintOf(member.sessionId, members)} />
            <span className="min-w-0 flex-1 truncate text-ui font-semibold text-cg-ink" title={member.title}>
              {member.title}
            </span>
            {member.role === "manager" ? <Chip>Manager</Chip> : null}
            <Button aria-label={`Open the chat of ${member.title}`} title="Open its chat" variant="icon" onClick={() => onOpenChat(member.sessionId)}>
              <MessageSquare aria-hidden="true" size={14} />
            </Button>
          </div>
          <div className="flex items-center justify-between gap-2">
            <Status member={member} />
            {member.role === "worker" ? (
              <span className="text-small text-cg-muted tabular-nums" title="Lines added and deleted since it started">
                {member.filesChanged === 0 ? (
                  "no changes yet"
                ) : (
                  <>
                    {plural(member.filesChanged, "file")} <span className="text-cg-add-fg">+{member.additions}</span>{" "}
                    <span className="text-cg-del-fg">−{member.deletions}</span>
                  </>
                )}
              </span>
            ) : null}
          </div>
          {member.branch ? (
            <p className="flex items-center gap-1 truncate font-mono text-small text-cg-muted" title={member.worktree ?? member.branch}>
              <GitBranch aria-hidden="true" className="flex-none" size={11} />
              <span className="truncate">{member.branch}</span>
            </p>
          ) : null}
          {member.problem ? (
            <p className="text-small text-cg-del-fg" role="status">
              {member.problem}
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

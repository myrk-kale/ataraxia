import { GitBranch, X } from "lucide-react";
import type { ReactNode } from "react";
import type { MemberView } from "../lib/workbench";
import { Button } from "../ui/Button";
import { Avatar, Status } from "./Avatar";

/**
 * The whole chat of one agent, down the right edge of the workbench from top to bottom. It is the
 * agent's own chat, so what it asks permission for can be answered here.
 */
export function AgentDrawer({
  member,
  tint,
  onClose,
  children,
}: {
  member: MemberView;
  tint: number | null;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <aside
      aria-label={`Chat of ${member.title}`}
      className="workbench-drawer flex h-full min-h-0 w-[min(520px,46%)] flex-none flex-col border-l border-cg-line bg-cg-panel"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          onClose();
        }
      }}
    >
      <header className="flex flex-none items-center gap-2.5 border-b border-cg-line px-4 py-2.5">
        <Avatar name={member.title} size={24} tint={tint} />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-ui font-semibold text-cg-ink" title={member.title}>
            {member.title}
          </span>
          <span className="flex min-w-0 items-center gap-2">
            <Status member={member} />
            {member.branch ? (
              <span className="flex min-w-0 items-center gap-1 text-small text-cg-muted">
                <GitBranch aria-hidden="true" className="flex-none" size={11} />
                <span className="truncate">{member.branch}</span>
              </span>
            ) : null}
          </span>
        </div>
        <Button aria-label="Close the chat" title="Close (Esc)" variant="icon" onClick={onClose}>
          <X aria-hidden="true" size={14} />
        </Button>
      </header>
      <div className="min-h-0 flex-1">{children}</div>
    </aside>
  );
}

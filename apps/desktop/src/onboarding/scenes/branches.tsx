import { Check, GitBranch, Lock } from "lucide-react";
import { Appear, Scene, Window } from "./kit";

const CHATS = [
  { chat: "Fix login", branch: "fix/login", note: "worktree opened", at: 12 },
  { chat: "Dark theme", branch: "feat/dark-theme", note: "worktree created with Parhel", at: 44 },
  { chat: "Refactor API", branch: "main", note: "in use by another chat, kept as is", at: 76 },
] as const;

export function ChatBranchesScene() {
  return (
    <Scene label="Three chats, each on its own branch and checkout; a branch already in use by another chat is not switched">
      <Window title="Chats" className="w-[460px]">
        <div className="grid gap-3 p-5 text-[15px]">
          {CHATS.map((row) => (
            <Appear key={row.chat} at={row.at} lift={6}>
              <div className="flex items-center gap-3 rounded-lg bg-cg-tint px-4 py-3">
                <GitBranch aria-hidden="true" className="text-cg-accent" size={18} />
                <div className="grid flex-1">
                  <span className="font-medium">{row.chat}</span>
                  <span className="text-[13px] text-cg-muted-strong">{row.branch} · {row.note}</span>
                </div>
                {row.branch === "main" ? (
                  <Lock aria-hidden="true" className="text-cg-amber" size={18} />
                ) : (
                  <Check aria-hidden="true" className="text-cg-green" size={18} />
                )}
              </div>
            </Appear>
          ))}
        </div>
      </Window>
    </Scene>
  );
}

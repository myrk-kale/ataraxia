import { FolderGit2, GitBranch, Plus, ShieldCheck, X } from "lucide-react";
import { useCurrentFrame } from "remotion";
import { Appear, Scene, Window } from "./kit";

export function TerminalTabsScene() {
  const frame = useCurrentFrame();
  const testing = frame >= 48 && frame < 146;
  return (
    <Scene label="A development server keeps running in Terminal 1 while tests run in Terminal 2. Closing the second tab returns to the server.">
      <div className="w-[470px]">
        <Window title="Workspace sandbox · app">
          <div className="flex items-center gap-2 px-4 pt-3 font-mono text-[13px]">
            {[1, 2].map((tab) => tab === 1 || testing ? (
              <Appear at={tab === 1 ? 0 : 48} key={tab} lift={4}>
                <span className={`flex items-center gap-3 rounded-cg-sm px-2 py-1 ${testing === (tab === 2) ? "bg-cg-tint font-semibold" : "text-cg-muted-strong"}`}>
                  Terminal {tab}
                  <X aria-hidden="true" size={13} />
                </span>
              </Appear>
            ) : null)}
            <Plus aria-hidden="true" size={15} />
          </div>
          <div className="h-[128px] p-5 font-mono text-[14px]">
            {testing ? (
              <Appear at={53} lift={4}>
                <p>$ pnpm test</p>
                <Appear at={92} lift={4}><p className="mt-2 text-cg-add-fg">24 tests passed</p></Appear>
              </Appear>
            ) : (
              <>
                <p>$ pnpm dev</p>
                <Appear at={16} lift={4}><p className="mt-2 text-cg-add-fg">Listening on localhost:3000</p></Appear>
                <Appear at={152} lift={4}><p>GET / 200</p></Appear>
              </>
            )}
          </div>
        </Window>
      </div>
    </Scene>
  );
}

const ROWS = [
  { label: "main checkout", detail: "protected · agents never write here", locked: true, at: 10 },
  { label: ".ataraxia/worktrees/fix-auth", detail: "chat 1 · created with Parhel", locked: false, at: 44 },
  { label: ".ataraxia/worktrees/ui-polish", detail: "chat 2 · own branch and .ataraxia/tmp", locked: false, at: 80 },
] as const;

export function WorktreeIsolationScene() {
  return (
    <Scene label="Header selectors pick the active worktree and branch for each chat while the main checkout stays protected and temporary files stay inside .ataraxia.">
      <div className="w-[470px]">
        <Window title="Header · Worktree & Branch">
          <div className="flex items-center gap-2 border-b border-cg-border px-4 py-2.5 text-[12px] font-medium">
            <span className="flex items-center gap-1.5 rounded-cg-sm bg-cg-tint px-2.5 py-1">
              <FolderGit2 aria-hidden="true" size={13} />
              fix-auth
            </span>
            <span className="flex items-center gap-1.5 rounded-cg-sm bg-cg-tint px-2.5 py-1">
              <GitBranch aria-hidden="true" size={13} />
              fix/auth
            </span>
          </div>
          <div className="grid gap-2.5 p-4 text-[13px]">
            {ROWS.map((row) => (
              <Appear key={row.label} at={row.at} lift={5}>
                <div className="flex items-center justify-between gap-3 rounded-lg bg-cg-tint px-3.5 py-2.5">
                  <div className="grid">
                    <span className="font-mono font-medium">{row.label}</span>
                    <span className="text-[12px] text-cg-muted-strong">{row.detail}</span>
                  </div>
                  <ShieldCheck aria-hidden="true" className={row.locked ? "text-cg-amber" : "text-cg-green"} size={16} />
                </div>
              </Appear>
            ))}
          </div>
        </Window>
      </div>
    </Scene>
  );
}

import { Check, ShieldCheck, TerminalSquare } from "lucide-react";
import { useCurrentFrame } from "remotion";
import { Appear, Pop, Scene, Window, progress } from "./kit";

/** The developer signs in once in the workspace terminal, and agents' reviewed commands use that login. */
export function WorkspaceSandboxScene() {
  const frame = useCurrentFrame();
  const signedIn = frame >= 52;
  const reviewed = frame >= 122;
  return (
    <Scene label="In the workspace sandbox terminal the developer runs gh auth login once. That login stays with the workspace. Then an agent runs gh pr list through run_outside_sandbox, Ataraxia reviews it, and it succeeds without touching personal credentials">
      <div className="grid w-[470px] gap-4">
        <Appear at={4} lift={10}>
          <Window title="Workspace sandbox · app">
            <div className="grid gap-2 p-4 font-mono text-[13px]">
              <p className="flex items-center justify-between">
                <span className="flex items-center gap-1.5">
                  <TerminalSquare aria-hidden="true" className="text-cg-muted-strong" size={14} />
                  $ gh auth login
                </span>
                {signedIn ? (
                  <Pop at={52}>
                    <span className="flex items-center gap-1 text-cg-add-fg">
                      <Check aria-hidden="true" size={15} /> saved to workspace
                    </span>
                  </Pop>
                ) : (
                  <span className="text-cg-muted-strong" style={{ opacity: 0.5 + 0.5 * progress(frame, 18, 20) }}>
                    signing in…
                  </span>
                )}
              </p>
              <Appear at={62} lift={4}>
                <p className="text-[12px] text-cg-muted-strong">Personal logins &amp; keychain stay hidden</p>
              </Appear>
            </div>
          </Window>
        </Appear>
        <Appear at={82} lift={10}>
          <div className="grid gap-2 rounded-2xl border border-cg-line bg-cg-panel p-4 font-mono text-[13px]">
            <p className="flex items-center justify-between">
              <span>run_outside_sandbox · gh pr list</span>
              {reviewed ? (
                <Pop at={122}>
                  <span className="flex items-center gap-1 text-cg-add-fg">
                    <ShieldCheck aria-hidden="true" size={15} /> reviewed, ok
                  </span>
                </Pop>
              ) : (
                <span className="text-cg-muted-strong" style={{ opacity: 0.5 + 0.5 * progress(frame, 92, 20) }}>
                  reviewing…
                </span>
              )}
            </p>
            <Appear at={134} lift={4}>
              <p className="text-[12px] text-cg-muted-strong">Uses this workspace&apos;s login · any CLI</p>
            </Appear>
          </div>
        </Appear>
      </div>
    </Scene>
  );
}

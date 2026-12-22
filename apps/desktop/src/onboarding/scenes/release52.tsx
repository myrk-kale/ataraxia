import { Plus, X } from "lucide-react";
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

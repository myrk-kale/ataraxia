import { Check } from "lucide-react";
import { Appear, Scene, Window } from "./kit";

export function HarnessPermissionsScene() {
  return (
    <Scene label="An agent asks to run a command, the developer's own permission settings decide, and it runs in the normal shell.">
      <div className="w-[470px]">
        <Window title="Terminal · app">
          <div className="h-[150px] p-5 font-mono text-[14px]">
            <Appear at={8} lift={4}><p>$ gh pr create</p></Appear>
            <Appear at={55} lift={4}>
              <p className="mt-3 flex items-center gap-2 text-cg-muted-strong">
                <Check aria-hidden="true" size={15} />
                Allowed by the agent's own permissions
              </p>
            </Appear>
            <Appear at={105} lift={4}><p className="mt-3 text-cg-add-fg">Pull request opened with your login</p></Appear>
          </div>
        </Window>
      </div>
    </Scene>
  );
}

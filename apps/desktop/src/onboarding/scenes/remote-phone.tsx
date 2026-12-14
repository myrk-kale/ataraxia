import { Layers, Pin, Smartphone, Undo2 } from "lucide-react";
import { Appear, Scene, Window } from "./kit";

export function RemotePhoneScene() {
  return (
    <Scene label="The phone's own app: a workspace selector, sessions you can pin and hide with Undo, and the usage limits of the chat">
      <Window title="Ataraxia on your phone" className="w-[460px]">
        <div className="grid gap-3 p-5 text-[15px]">
          <Appear at={12} lift={6}><div className="flex items-center gap-3 rounded-lg bg-cg-tint px-4 py-3"><Layers size={18} aria-hidden="true" /> Workspace · Ataraxia</div></Appear>
          <Appear at={42} lift={6}><div className="flex items-center gap-3 rounded-lg bg-cg-tint px-4 py-3"><Smartphone size={18} aria-hidden="true" /> Hold a session to select, pin or hide it</div></Appear>
          <Appear at={72} lift={6}><div className="flex items-center gap-3 rounded-lg bg-cg-tint px-4 py-3"><Pin size={18} aria-hidden="true" /> Pinned <Undo2 size={18} aria-hidden="true" /> Undo</div></Appear>
        </div>
      </Window>
    </Scene>
  );
}

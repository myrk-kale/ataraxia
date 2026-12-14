import { AppWindow, FolderOpen, Globe, Smartphone } from "lucide-react";
import { Appear, Scene, Window } from "./kit";

export function RemoteDesktopScene() {
  return (
    <Scene label="A phone connected to the desktop, with windows, folders and browser available">
      <Window title="Remote desktop" className="w-[460px]">
        <div className="grid gap-3 p-5 text-[15px]">
          <Appear at={12} lift={6}><div className="flex items-center gap-3 rounded-lg bg-cg-tint px-4 py-3"><Smartphone size={18} aria-hidden="true" /> Connected · unlocked</div></Appear>
          <Appear at={42} lift={6}><div className="flex items-center gap-3 rounded-lg bg-cg-tint px-4 py-3"><AppWindow size={18} aria-hidden="true" /> Your windows and chats</div></Appear>
          <Appear at={72} lift={6}><div className="flex items-center gap-3 rounded-lg bg-cg-tint px-4 py-3"><FolderOpen size={18} aria-hidden="true" /> Files and folders <Globe size={18} aria-hidden="true" /> Browser</div></Appear>
        </div>
      </Window>
    </Scene>
  );
}

import { Lock, MessagesSquare, RefreshCw, Settings, SquarePen } from "lucide-react";
import { useEffect, useState } from "react";
import { Desktop } from "./Desktop";
import { useConnection } from "./lib/connection";
import { go, useRoute } from "./lib/route";
import { useOverview } from "./lib/useOverview";
import { useWide } from "./lib/useWide";
import { Chat } from "./screens/Chat";
import { Home } from "./screens/Home";
import { NewChat } from "./screens/NewChat";
import { Pair } from "./screens/Pair";
import { SettingsScreen } from "./screens/Settings";
import { Unlock } from "./screens/Unlock";
import { Chrome } from "./ui/Chrome";
import { useMenuSource } from "./ui/menu";
import { SessionsList } from "./ui/SessionsList";
import { useSnackbar } from "./ui/snackbar";
import { TabBar } from "./ui/TabBar";
import { AtaraxiaMark, Loader } from "./ui/primitives";

/** How much of the bottom edge the bars take, so a notice never sits on top of them. */
function useBottomOffset(px: number) {
  useEffect(() => {
    document.documentElement.style.setProperty("--bar-h", `${px}px`);
    return () => void document.documentElement.style.removeProperty("--bar-h");
  }, [px]);
}

function WorkspaceShell() {
  const route = useRoute();
  const wide = useWide();
  const overview = useOverview();
  const { client } = useConnection();
  const snackbar = useSnackbar();
  const selectedId = route.name === "chat" ? route.id : null;
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [selecting, setSelecting] = useState(false);
  const selectedWorkspaceId = overview.data?.workspaces.some((workspace) => workspace.id === workspaceId)
    ? workspaceId
    : overview.data?.workspaces[0]?.id ?? null;
  const waiting = overview.data?.chats.filter((chat) => chat.status === "waiting-permission").length ?? 0;
  const tabs = !wide && route.name !== "chat" && !selecting;
  useBottomOffset(tabs ? 68 : selecting ? 72 : route.name === "chat" ? 112 : 0);

  function selectWorkspace(id: string) {
    setWorkspaceId(id);
    if (route.name === "chat") go("/");
  }

  // Right click, or a long press on empty ground: the app's own menu, never the browser's.
  useMenuSource("app", {
    items: () => [
      { id: "sessions", label: "Sessions", icon: <MessagesSquare className="size-4" />, run: () => go("/") },
      { id: "new", label: "New chat", icon: <SquarePen className="size-4" />, run: () => go("/new") },
      { id: "settings", label: "Settings", icon: <Settings className="size-4" />, run: () => go("/settings") },
      { kind: "separator", id: "sync-separator" },
      {
        id: "sync",
        label: "Sync now",
        icon: <RefreshCw className="size-4" />,
        run: () => void overview.reload().then(() => snackbar.show("Up to date")),
      },
      { id: "lock", label: "Lock connection", icon: <Lock className="size-4" />, run: () => client.lock() },
    ],
  });

  return (
    <div className={wide ? "flex h-full w-full overflow-hidden bg-panel" : "flex h-full w-full overflow-hidden bg-canvas"}>
      {wide ? (
        <aside aria-label="Sessions" className="h-full w-[20.5rem] shrink-0 border-r border-line">
          <SessionsList
            data={overview.data}
            error={overview.error}
            loading={overview.loading}
            connected={overview.connected}
            reload={overview.reload}
            selectedId={selectedId}
            workspaceId={selectedWorkspaceId}
            onSelectWorkspace={selectWorkspace}
          />
        </aside>
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="min-h-0 flex-1">
          {route.name === "chat" ? (
            <Chat key={route.id} id={route.id} overview={overview.data} />
          ) : route.name === "new" ? (
            <NewChat key={selectedWorkspaceId} data={overview.data} error={overview.error} workspaceId={selectedWorkspaceId} />
          ) : route.name === "settings" ? (
            <SettingsScreen />
          ) : (
            <Home
              data={overview.data}
              error={overview.error}
              loading={overview.loading}
              connected={overview.connected}
              reload={overview.reload}
              workspaceId={selectedWorkspaceId}
              onSelectWorkspace={selectWorkspace}
              onSelectingChange={setSelecting}
            />
          )}
        </div>
        {tabs ? <TabBar route={route} waiting={waiting} /> : null}
      </div>
    </div>
  );
}

export function App() {
  const { loaded, status } = useConnection();

  if (!loaded) {
    return (
      <main className="cg-ambient-glow flex h-full flex-col items-center justify-center gap-5 bg-canvas px-6 safe-top safe-bottom">
        <div className="grid size-16 place-items-center rounded-[20px] border border-line bg-panel shadow-pop">
          <AtaraxiaMark size={36} />
        </div>
        <Loader label="Opening Ataraxia" />
      </main>
    );
  }
  if (status.kind === "unpaired") {
    return (
      <Chrome>
        <Pair />
      </Chrome>
    );
  }
  if (status.kind === "locked") {
    return (
      <Chrome>
        <Unlock />
      </Chrome>
    );
  }
  return (
    <Desktop
      fallback={
        <Chrome>
          <WorkspaceShell />
        </Chrome>
      }
    />
  );
}

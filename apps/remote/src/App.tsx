import { Desktop } from "./Desktop";
import { useConnection } from "./lib/connection";
import { useOverview } from "./lib/useOverview";
import { useRoute } from "./lib/route";
import { Chat } from "./screens/Chat";
import { Home } from "./screens/Home";
import { NewChat } from "./screens/NewChat";
import { Pair } from "./screens/Pair";
import { SettingsScreen } from "./screens/Settings";
import { Unlock } from "./screens/Unlock";
import { SessionsList } from "./ui/SessionsList";
import { Loader } from "./ui/primitives";

function WorkspaceShell() {
  const route = useRoute();
  const overview = useOverview();
  const selectedId = route.name === "chat" ? route.id : null;

  return (
    <div className="flex h-full w-full overflow-hidden bg-panel">
      {/* Persistent Ataraxia sidebar on wide viewports; mobile uses Home screen for Sessions. */}
      <aside aria-label="Sessions" className="hidden h-full w-[20.5rem] shrink-0 border-r border-line lg:block">
        <SessionsList
          data={overview.data}
          error={overview.error}
          loading={overview.loading}
          connected={overview.connected}
          reload={overview.reload}
          selectedId={selectedId}
        />
      </aside>
      <div className="min-w-0 flex-1">
        {route.name === "chat" ? (
          <Chat key={route.id} id={route.id} overview={overview.data} />
        ) : route.name === "new" ? (
          <NewChat data={overview.data} error={overview.error} />
        ) : route.name === "settings" ? (
          <SettingsScreen />
        ) : (
          <Home
            data={overview.data}
            error={overview.error}
            loading={overview.loading}
            connected={overview.connected}
            reload={overview.reload}
          />
        )}
      </div>
    </div>
  );
}

export function App() {
  const { loaded, status } = useConnection();

  if (!loaded) {
    return (
      <main className="flex h-full items-center justify-center bg-panel">
        <Loader label="Opening Ataraxia" />
      </main>
    );
  }
  if (status.kind === "unpaired") {
    return <Pair />;
  }
  if (status.kind === "locked") {
    return <Unlock />;
  }
  return <Desktop fallback={<WorkspaceShell />} />;
}

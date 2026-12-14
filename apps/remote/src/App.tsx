import { useConnection } from "./lib/connection";
import { useRoute } from "./lib/route";
import { Chat } from "./screens/Chat";
import { Home } from "./screens/Home";
import { NewChat } from "./screens/NewChat";
import { Pair } from "./screens/Pair";
import { SettingsScreen } from "./screens/Settings";
import { Unlock } from "./screens/Unlock";

export function App() {
  const { loaded, status } = useConnection();
  const route = useRoute();

  if (!loaded) {
    return <p role="status" className="p-6 text-muted">Opening…</p>;
  }
  if (status.kind === "unpaired") {
    return <Pair />;
  }
  if (status.kind === "locked") {
    return <Unlock />;
  }
  switch (route.name) {
    case "chat":
      return <Chat key={route.id} id={route.id} />;
    case "new":
      return <NewChat />;
    case "settings":
      return <SettingsScreen />;
    default:
      return <Home />;
  }
}

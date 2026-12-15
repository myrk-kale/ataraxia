import clsx from "clsx";
import { MessagesSquare, Settings, SquarePen } from "lucide-react";
import { go, type Route } from "../lib/route";

const TABS = [
  { name: "home", path: "/", label: "Sessions", Icon: MessagesSquare },
  { name: "new", path: "/new", label: "New chat", Icon: SquarePen },
  { name: "settings", path: "/settings", label: "Settings", Icon: Settings },
] as const;

/** Tabs at the foot of the phone's screens. A chat is pushed over them and has none; a wide screen has a sidebar instead. */
export function TabBar({ route, waiting }: { route: Route; waiting: number }) {
  return (
    <nav aria-label="Main" className="cg-tabbar">
      {TABS.map(({ name, path, label, Icon }) => {
        const current = route.name === name;
        return (
          <a
            key={name}
            href={`#${path}`}
            aria-current={current ? "page" : undefined}
            onClick={(event) => {
              event.preventDefault();
              if (!current) go(path);
            }}
            className={clsx("cg-tab", current && "is-current")}
          >
            <span className="cg-tab-icon">
              <Icon aria-hidden="true" className="size-[20px]" strokeWidth={current ? 2.2 : 1.75} />
              {name === "home" && waiting > 0 ? (
                <span className="cg-badge" aria-label={`${waiting} need approval`}>
                  {waiting}
                </span>
              ) : null}
            </span>
            <span>{label}</span>
          </a>
        );
      })}
    </nav>
  );
}

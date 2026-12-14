import clsx from "clsx";
import { ArrowLeft, Check } from "lucide-react";
import { useState } from "react";
import { useConnection } from "../lib/connection";
import { back } from "../lib/route";
import { ACCENTS, applyAccent, applyTheme, readAccent, readTheme, type AccentName, type ThemeChoice } from "../lib/theme";
import { useWide } from "../lib/useWide";
import { Group, Row } from "../ui/Groups";
import { LargeTitleScreen } from "../ui/LargeTitle";
import { Sheet } from "../ui/Sheet";
import { Button } from "../ui/primitives";

const THEMES: { value: ThemeChoice; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

export function SettingsScreen() {
  const { host, status, client, deviceName, refresh } = useConnection();
  const wide = useWide();
  const [name, setName] = useState(deviceName);
  const [theme, setTheme] = useState<ThemeChoice>(() => readTheme());
  const [accent, setAccent] = useState<AccentName>(() => readAccent());
  const [confirming, setConfirming] = useState(false);

  const transport =
    status.kind === "connected"
      ? status.transport === "p2p"
        ? "Direct, peer to peer"
        : "Relay, end-to-end encrypted"
      : "Not connected";

  return (
    <LargeTitleScreen
      title="Settings"
      leading={
        wide ? (
          <button type="button" aria-label="Back" onClick={back} className="cg-bar-button">
            <ArrowLeft aria-hidden="true" className="size-5" />
          </button>
        ) : undefined
      }
    >
      <div className="mx-auto w-full max-w-[600px] pb-10">
        <Group title="Appearance" footer="The accent colour marks what is selected and what you can tap. It keeps its contrast in both themes.">
          <div className="px-4 py-3">
            <div role="radiogroup" aria-label="Theme" className="cg-segmented">
              {THEMES.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  role="radio"
                  aria-checked={theme === item.value}
                  onClick={() => {
                    setTheme(item.value);
                    applyTheme(item.value);
                  }}
                  className="cg-segment"
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
          <div className="px-4 py-3">
            <p className="mb-2 text-[13px] font-medium text-muted" id="accent-label">
              Accent colour
            </p>
            <div role="radiogroup" aria-labelledby="accent-label" className="flex flex-wrap gap-2">
              {(Object.keys(ACCENTS) as AccentName[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  role="radio"
                  aria-checked={accent === key}
                  aria-label={ACCENTS[key].label}
                  onClick={() => {
                    setAccent(key);
                    applyAccent(key);
                  }}
                  className={clsx("cg-swatch", accent === key && "is-on")}
                  style={{ ["--swatch" as string]: ACCENTS[key].light.fg, ["--swatch-dark" as string]: ACCENTS[key].dark.fg }}
                >
                  {accent === key ? <Check aria-hidden="true" className="size-4 text-white" strokeWidth={3} /> : null}
                </button>
              ))}
            </div>
          </div>
        </Group>

        <Group title="Computer">
          <Row label="Paired with">{host?.hostName ?? "None"}</Row>
          <Row label="Connection">{transport}</Row>
          <Row label="Key protection" stacked>
            <span className="text-[14px]">
              {host?.hardwareVault
                ? "Sealed with this device's passkey (PRF): opens only after biometric verification."
                : "Sealed with a non-extractable browser key (passkey PRF unavailable on this device)."}
            </span>
          </Row>
        </Group>

        <Group title="This device" footer="Shown in Ataraxia Settings on your computer when this device pairs.">
          <form
            className="flex gap-2 px-4 py-3"
            onSubmit={(event) => {
              event.preventDefault();
              void client.setDeviceName(name).then(refresh);
            }}
          >
            <label className="min-w-0 flex-1">
              <span className="sr-only">Name of this device</span>
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={64}
                className="min-h-11 w-full rounded-lg border border-line-strong bg-panel px-3 text-[16px] text-ink"
              />
            </label>
            <Button type="submit" variant="secondary" disabled={!name.trim() || name === deviceName}>
              Save
            </Button>
          </form>
        </Group>

        <Group title="Pairing" footer="You can also revoke this device anytime from Settings, Remote, on your computer.">
          <Row
            label="Lock connection"
            onClick={() => {
              client.lock();
            }}
          />
          <Row label="Forget this computer" danger onClick={() => setConfirming(true)} />
        </Group>
      </div>

      <Sheet open={confirming} title={`Forget ${host?.hostName ?? "your computer"}?`} onClose={() => setConfirming(false)}>
        <p className="mt-2 text-[15px] text-muted-strong">
          This cannot be undone from here. To reconnect later, pair again with a new link from your computer.
        </p>
        <div className="mt-5 grid gap-2">
          <Button
            variant="danger"
            onClick={() =>
              void client.unpair().then(() => {
                location.hash = "/";
                refresh();
              })
            }
          >
            Forget computer
          </Button>
          <Button variant="quiet" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
        </div>
      </Sheet>
    </LargeTitleScreen>
  );
}

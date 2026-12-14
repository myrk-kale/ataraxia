import clsx from "clsx";
import { ArrowLeft, Check, Laptop, Lock, Monitor, Moon, Radio, ShieldCheck, Smartphone, Sun, Unlink } from "lucide-react";
import { useState } from "react";
import { useConnection } from "../lib/connection";
import { back } from "../lib/route";
import { ACCENTS, applyAccent, applyTheme, readAccent, readTheme, type AccentName, type ThemeChoice } from "../lib/theme";
import { useWide } from "../lib/useWide";
import { Group, Row } from "../ui/Groups";
import { LargeTitleScreen } from "../ui/LargeTitle";
import { Sheet } from "../ui/Sheet";
import { Button } from "../ui/primitives";

const THEMES: { value: ThemeChoice; label: string; Icon: typeof Monitor }[] = [
  { value: "system", label: "System", Icon: Monitor },
  { value: "light", label: "Light", Icon: Sun },
  { value: "dark", label: "Dark", Icon: Moon },
];

export function SettingsScreen() {
  const { host, status, client, deviceName, refresh } = useConnection();
  const wide = useWide();
  const [name, setName] = useState(deviceName);
  const [theme, setTheme] = useState<ThemeChoice>(() => readTheme());
  const [accent, setAccent] = useState<AccentName>(() => readAccent());
  const [confirming, setConfirming] = useState(false);

  const connected = status.kind === "connected";
  const transport = connected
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
      <div className="mx-auto w-full max-w-[600px] pb-12">
        {/* Paired computer status overview card */}
        <section className="mx-4 mb-6" aria-label="Connection status">
          <div className="cg-ambient-glow rounded-[22px] border border-line bg-panel p-5 shadow-lift">
            <div className="flex items-center gap-3.5">
              <div
                aria-hidden="true"
                className={clsx(
                  "grid size-12 shrink-0 place-items-center rounded-2xl border",
                  connected ? "border-green/25 bg-green-bg text-green" : "border-line bg-tint text-muted-strong",
                )}
              >
                <Laptop className="size-6" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[17px] font-semibold tracking-[-0.015em] text-ink">
                  {host?.hostName ?? "No computer paired"}
                </p>
                <p className="mt-0.5 flex items-center gap-2 text-[13px] text-muted-strong">
                  <span
                    aria-hidden="true"
                    className={clsx(
                      "size-2 shrink-0 rounded-full",
                      connected ? "bg-green" : status.kind === "offline" ? "bg-red" : "bg-amber",
                    )}
                  />
                  <span className="truncate">{transport}</span>
                </p>
              </div>
              {host?.hardwareVault ? (
                <span
                  title="Passkey PRF hardware vault"
                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-accent/25 bg-accent-bg px-2.5 py-1 text-[11.5px] font-semibold text-accent"
                >
                  <ShieldCheck aria-hidden="true" className="size-3.5" />
                  Sealed
                </span>
              ) : null}
            </div>
          </div>
        </section>

        <Group title="Appearance" footer="The accent colour marks what is selected and what you can tap. It keeps its contrast in both themes.">
          <div className="p-4">
            <div role="radiogroup" aria-label="Theme" className="cg-segmented">
              {THEMES.map(({ value, label, Icon }) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={theme === value}
                  onClick={() => {
                    setTheme(value);
                    applyTheme(value);
                  }}
                  className="cg-segment"
                >
                  <Icon aria-hidden="true" className="size-4" />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="p-4">
            <div className="mb-3 flex items-center justify-between">
              <p className="text-[13px] font-semibold text-muted" id="accent-label">
                Accent colour
              </p>
              <span className="text-[13px] font-medium text-accent">{ACCENTS[accent].label}</span>
            </div>
            <div role="radiogroup" aria-labelledby="accent-label" className="flex flex-wrap items-center justify-between gap-2 sm:justify-start sm:gap-3">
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
                  {accent === key ? <Check aria-hidden="true" className="size-4 text-on-primary" strokeWidth={3} /> : null}
                </button>
              ))}
            </div>
          </div>
        </Group>

        <Group title="Computer">
          <Row label="Paired with" icon={<Laptop className="size-4" />}>
            {host?.hostName ?? "None"}
          </Row>
          <Row label="Connection" icon={<Radio className="size-4" />}>
            {transport}
          </Row>
          <Row label="Key protection" icon={<ShieldCheck className="size-4" />} stacked>
            <span className="text-[13.5px]">
              {host?.hardwareVault
                ? "Sealed with this device's passkey (PRF): opens only after biometric verification."
                : "Sealed with a non-extractable browser key (passkey PRF unavailable on this device)."}
            </span>
          </Row>
        </Group>

        <Group title="This device" footer="Shown in Ataraxia Settings on your computer when this device pairs.">
          <form
            className="flex items-center gap-2.5 p-4"
            onSubmit={(event) => {
              event.preventDefault();
              void client.setDeviceName(name).then(refresh);
            }}
          >
            <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-xl bg-tint text-muted-strong">
              <Smartphone className="size-4" />
            </span>
            <label className="min-w-0 flex-1">
              <span className="sr-only">Name of this device</span>
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={64}
                className="min-h-11 w-full rounded-xl border border-line-strong bg-canvas px-3.5 text-[15px] text-ink"
              />
            </label>
            <Button type="submit" variant="primary" size="sm" disabled={!name.trim() || name === deviceName}>
              Save
            </Button>
          </form>
        </Group>

        <Group title="Pairing" footer="You can also revoke this device anytime from Settings, Remote, on your computer.">
          <Row
            label="Lock connection"
            icon={<Lock className="size-4" />}
            onClick={() => {
              client.lock();
            }}
          />
          <Row label="Forget this computer" icon={<Unlink className="size-4" />} danger onClick={() => setConfirming(true)} />
        </Group>
      </div>

      <Sheet open={confirming} title={`Forget ${host?.hostName ?? "your computer"}?`} onClose={() => setConfirming(false)}>
        <p className="mt-2.5 text-[15px] leading-relaxed text-muted-strong">
          This cannot be undone from here. To reconnect later, pair again with a new link from your computer.
        </p>
        <div className="mt-6 grid gap-2.5">
          <Button
            variant="danger"
            size="md"
            className="w-full"
            onClick={() =>
              void client.unpair().then(() => {
                location.hash = "/";
                refresh();
              })
            }
          >
            Forget computer
          </Button>
          <Button variant="quiet" size="md" className="w-full" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
        </div>
      </Sheet>
    </LargeTitleScreen>
  );
}

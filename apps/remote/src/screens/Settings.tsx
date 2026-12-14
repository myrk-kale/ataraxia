import clsx from "clsx";
import { ArrowLeft } from "lucide-react";
import { useState } from "react";
import { useConnection } from "../lib/connection";
import { back } from "../lib/route";
import { applyTheme, readTheme, type ThemeChoice } from "../lib/theme";
import { Button, Screen } from "../ui/primitives";

const THEMES: { value: ThemeChoice; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

export function SettingsScreen() {
  const { host, status, client, deviceName, refresh } = useConnection();
  const [name, setName] = useState(deviceName);
  const [theme, setTheme] = useState<ThemeChoice>(() => readTheme());
  const [confirming, setConfirming] = useState(false);

  const transport =
    status.kind === "connected"
      ? status.transport === "p2p"
        ? "Direct, peer to peer"
        : "Through the relay (end-to-end encrypted)"
      : "Not connected";

  function chooseTheme(next: ThemeChoice) {
    setTheme(next);
    applyTheme(next);
  }

  return (
    <Screen className="bg-panel">
      <header className="safe-top flex min-h-14 flex-none items-center gap-2 border-b border-line px-3 sm:px-6">
        <button
          type="button"
          aria-label="Back"
          onClick={back}
          className="grid size-10 place-items-center rounded-md text-muted-strong transition-colors hover:bg-tint hover:text-ink active:bg-line"
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
        </button>
        <h1 className="text-[14.5px] font-semibold tracking-[-0.01em] text-ink">Settings</h1>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-8 safe-bottom">
        <div className="mx-auto w-full max-w-[600px] divide-y divide-line">
          <section aria-labelledby="appearance" className="pb-6">
            <h2 id="appearance" className="text-[13px] font-semibold text-muted-strong">
              Appearance
            </h2>
            <p className="mt-1 text-[13px] text-muted">Match your device or choose Light or Dark.</p>
            <div className="mt-3 inline-flex rounded-md border border-line bg-sidebar p-1">
              {THEMES.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  aria-pressed={theme === item.value}
                  onClick={() => chooseTheme(item.value)}
                  className={clsx(
                    "min-h-9 rounded-sm px-3.5 text-[13px] font-medium transition-colors",
                    theme === item.value
                      ? "bg-panel text-ink shadow-lift"
                      : "text-muted-strong hover:text-ink",
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </section>

          <section aria-labelledby="computer" className="py-6">
            <h2 id="computer" className="text-[13px] font-semibold text-muted-strong">
              Computer
            </h2>
            <dl className="mt-3 space-y-3.5 text-[14px]">
              <div className="flex flex-col gap-0.5 sm:flex-row sm:justify-between">
                <dt className="text-muted">Paired with</dt>
                <dd className="font-medium text-ink">{host?.hostName ?? "None"}</dd>
              </div>
              <div className="flex flex-col gap-0.5 sm:flex-row sm:justify-between">
                <dt className="text-muted">Connection</dt>
                <dd className="font-medium text-ink">{transport}</dd>
              </div>
              <div>
                <dt className="text-muted">Key protection</dt>
                <dd className="mt-1 text-[13.5px] text-muted-strong">
                  {host?.hardwareVault
                    ? "Sealed with this device's passkey (PRF): opens only after biometric verification."
                    : "Sealed with a non-extractable browser key (passkey PRF unavailable on this device)."}
                </dd>
              </div>
            </dl>
          </section>

          <section aria-labelledby="phone" className="py-6">
            <h2 id="phone" className="text-[13px] font-semibold text-muted-strong">
              This device
            </h2>
            <form
              className="mt-3 flex gap-2"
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
                  className="min-h-11 w-full rounded-md border border-line-strong bg-panel px-3 text-[14px] text-ink"
                />
              </label>
              <Button type="submit" variant="secondary" disabled={!name.trim() || name === deviceName}>
                Save
              </Button>
            </form>
            <p className="mt-2 text-[12.5px] text-muted">
              Shown in Ataraxia Settings on your computer when this device pairs.
            </p>
          </section>

          <section aria-labelledby="forget" className="pt-6">
            <h2 id="forget" className="text-[13px] font-semibold text-muted-strong">
              Pairing
            </h2>
            <Button variant="quiet" onClick={() => client.lock()}>Lock connection</Button>
            {confirming ? (
              <div className="mt-3 space-y-3 rounded-lg border border-line bg-tint p-4">
                <p className="text-[14px] text-ink">
                  This device will forget <strong>{host?.hostName ?? "your computer"}</strong>. To reconnect later, pair again with a new link.
                </p>
                <div className="flex flex-wrap gap-2">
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
              </div>
            ) : (
              <Button variant="quiet" className="mt-3 text-red hover:border-red/40" onClick={() => setConfirming(true)}>
                Forget this computer
              </Button>
            )}
            <p className="mt-2 text-[12.5px] text-muted">
              You can also revoke this device anytime from Settings, Remote, on your computer.
            </p>
          </section>
        </div>
      </div>
    </Screen>
  );
}

import clsx from "clsx";
import { ArrowLeft, Bell, Check, Laptop, Lock, Monitor, Moon, Radio, Send, ShieldCheck, Smartphone, Sun, Unlink } from "lucide-react";
import { useEffect, useState } from "react";
import { useConnection } from "../lib/connection";
import { disablePush, enablePush, getPushSupport, isPushOptedIn } from "../lib/push";
import { back } from "../lib/route";
import { ACCENTS, applyAccent, applyTheme, readAccent, readTheme, type AccentName, type ThemeChoice } from "../lib/theme";
import { useWide } from "../lib/useWide";
import { Group, Row } from "../ui/Groups";
import { LargeTitleScreen } from "../ui/LargeTitle";
import { Sheet } from "../ui/Sheet";
import { Button, Notice } from "../ui/primitives";
import { useSnackbar } from "../ui/snackbar";

const THEMES: { value: ThemeChoice; label: string; Icon: typeof Monitor }[] = [
  { value: "system", label: "System", Icon: Monitor },
  { value: "light", label: "Light", Icon: Sun },
  { value: "dark", label: "Dark", Icon: Moon },
];

export function SettingsScreen() {
  const { host, status, client, call, deviceName, refresh } = useConnection();
  const snackbar = useSnackbar();
  const wide = useWide();
  const [name, setName] = useState(deviceName);
  const [theme, setTheme] = useState<ThemeChoice>(() => readTheme());
  const [accent, setAccent] = useState<AccentName>(() => readAccent());
  const [confirming, setConfirming] = useState(false);

  const support = getPushSupport();
  const [pushOn, setPushOn] = useState(() => support.supported && support.permission === "granted" && isPushOptedIn());
  const [pushBusy, setPushBusy] = useState(false);
  const [pushTesting, setPushTesting] = useState(false);
  const [pushHostUnsupported, setPushHostUnsupported] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);

  const connected = status.kind === "connected";

  useEffect(() => {
    if (!connected || !support.supported) {
      return;
    }
    let live = true;
    call("push.status", undefined).then(
      (result) => {
        if (!live) return;
        setPushHostUnsupported(false);
        setPushOn(result.subscribed && Notification.permission === "granted");
      },
      (reason: unknown) => {
        if (!live) return;
        const msg = reason instanceof Error ? reason.message : "";
        if (/Unknown request/i.test(msg)) {
          setPushHostUnsupported(true);
        }
      },
    );
    return () => {
      live = false;
    };
  }, [call, connected, support.supported]);

  async function togglePush() {
    if (pushBusy || !connected) return;
    setPushBusy(true);
    setPushError(null);
    try {
      if (pushOn) {
        await disablePush(call);
        setPushOn(false);
        snackbar.show("Push notifications disabled");
      } else {
        await enablePush(call);
        setPushOn(true);
        snackbar.show("Push notifications enabled");
      }
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : "Could not update push notifications.";
      setPushError(/Unknown request/i.test(msg) ? "Update Ataraxia on your computer to enable push notifications." : msg);
    } finally {
      setPushBusy(false);
    }
  }

  async function sendTest() {
    if (pushTesting || !connected) return;
    setPushTesting(true);
    setPushError(null);
    try {
      const result = await call("push.test", undefined);
      if (result.ok) {
        snackbar.show("Test notification sent");
      } else {
        setPushError(`Push service replied with status ${result.status}.`);
      }
    } catch (reason) {
      setPushError(reason instanceof Error ? reason.message : "Could not send test notification.");
    } finally {
      setPushTesting(false);
    }
  }

  const pushSummary = !support.supported
    ? support.reason === "ios-install"
      ? "Add to Home Screen on iOS first"
      : "Not supported in this browser"
    : support.permission === "denied"
      ? "Blocked in browser settings"
      : pushHostUnsupported
        ? "Update Ataraxia on your computer"
        : pushOn
          ? "Active in background"
          : "Off";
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

        <Group
          title="Notifications"
          footer="Alerts arrive in the background without unlocking your phone: command approvals, agent questions, paused queues, decisions, and errors."
        >
          <Row label="Push notifications" icon={<Bell className="size-4" />}>
            <div className="flex items-center gap-3">
              <span className="text-[13px] text-muted-strong">{pushSummary}</span>
              <button
                type="button"
                role="switch"
                aria-label="Push notifications"
                aria-checked={pushOn}
                disabled={!connected || !support.supported || support.permission === "denied" || pushHostUnsupported || pushBusy}
                onClick={() => void togglePush()}
                className={clsx(
                  "relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors disabled:opacity-40",
                  pushOn ? "border-accent bg-accent" : "border-line-strong bg-tint",
                )}
              >
                <span
                  aria-hidden="true"
                  className={clsx(
                    "block size-5 rounded-full bg-panel shadow-lift transition-transform",
                    pushOn ? "translate-x-6" : "translate-x-1",
                  )}
                />
              </button>
            </div>
          </Row>
          {pushOn && connected && !pushHostUnsupported ? (
            <Row
              label={pushTesting ? "Sending test notification…" : "Send test notification"}
              icon={<Send className="size-4" />}
              onClick={() => void sendTest()}
            />
          ) : null}
          {pushError ? (
            <div className="p-3.5">
              <Notice tone="error" title="Notifications">
                {pushError}
              </Notice>
            </div>
          ) : null}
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

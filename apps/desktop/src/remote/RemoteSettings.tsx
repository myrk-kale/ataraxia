import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import qrcode from "qrcode-generator";
import { useCallback, useEffect, useMemo, useState } from "react";
import { SettingRow } from "../app/appearance/AppearanceSettings";
import { Button } from "../ui/Button";
import { Toggle } from "../ui/Overlay";
import { COMMAND_EVENT, SERVER, STATE_EVENT, type HostState, type RemoteCommand } from "./shared";

const send = (command: RemoteCommand) => emit(COMMAND_EVENT, command);

type Level = 0 | 1 | 2;

const LEVELS: { value: Level; label: string }[] = [
  { value: 0, label: "Read only" },
  { value: 1, label: "Read and send messages" },
  { value: 2, label: "All chat actions" },
];

function Qr({ text }: { text: string }) {
  const cells = useMemo(() => {
    const code = qrcode(0, "M");
    code.addData(text);
    code.make();
    const count = code.getModuleCount();
    const dark: [number, number][] = [];
    for (let row = 0; row < count; row++) {
      for (let col = 0; col < count; col++) {
        if (code.isDark(row, col)) {
          dark.push([col, row]);
        }
      }
    }
    return { count, dark };
  }, [text]);
  const size = cells.count + 4;
  return (
    <svg
      aria-label="QR code to pair a phone"
      className="h-48 w-48 shrink-0 rounded-cg-md border border-cg-line bg-white"
      role="img"
      shapeRendering="crispEdges"
      viewBox={`0 0 ${size} ${size}`}
    >
      {cells.dark.map(([x, y]) => (
        <rect fill="#232522" height="1" key={`${x}-${y}`} width="1" x={x + 2} y={y + 2} />
      ))}
    </svg>
  );
}

function useCountdown(until: number | null): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (until === null) {
      return;
    }
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [until]);
  return until === null ? 0 : Math.max(0, Math.ceil((until - now) / 1000));
}

function Select({ label, value, onChange }: { label: string; value: Level; onChange: (level: Level) => void }) {
  return (
    <label className="flex items-center gap-2 text-small text-cg-muted-strong">
      <span className="sr-only">{label}</span>
      <select
        aria-label={label}
        className="rounded-cg-md border border-cg-line bg-cg-panel px-2 py-1 text-small text-cg-ink"
        onChange={(event) => onChange(Number(event.target.value) as Level)}
        value={value}
      >
        {LEVELS.map((level) => (
          <option key={level.value} value={level.value}>
            {level.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function Pairing({ state }: { state: NonNullable<HostState["pairing"]> }) {
  const seconds = useCountdown(state.expiresAt);
  const [copied, setCopied] = useState(false);
  const [level, setLevel] = useState<Level>(2);
  if (state.request) {
    return (
      <div className="flex flex-col gap-3 rounded-cg-md border border-cg-line bg-cg-tint p-4" role="alertdialog" aria-label="Approve a phone">
        <p className="text-ui text-cg-ink">
          <strong>{state.request.name}</strong> wants to connect to this computer.
        </p>
        <p className="text-small text-cg-muted-strong">Approve it only if the phone shows this same number.</p>
        <p aria-label={`Confirmation number ${state.request.sas}`} className="font-mono text-2xl font-semibold tracking-widest text-cg-ink">
          {state.request.sas}
        </p>
        {state.request.syncedPasskey ? (
          <p className="text-small text-cg-muted-strong" role="note">
            This phone's passkey is synced to the person's other devices (iCloud Keychain or Google Password Manager). The key that signs
            for it stays on the phone, and is sealed with the passkey.
          </p>
        ) : null}
        {state.request.hardwareVault ? null : (
          <p className="text-small text-cg-red" role="note">
            This phone cannot seal its key with the passkey, so the key is only protected by the browser. Allow it only if you trust that
            phone.
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-small text-cg-muted-strong">Let this phone do</span>
          <Select label="What this phone may do" onChange={setLevel} value={level} />
        </div>
        <div className="flex gap-2">
          <Button onClick={() => void send({ cmd: "approve", level })} variant="primary">
            Approve
          </Button>
          <Button onClick={() => void send({ cmd: "deny" })}>Deny</Button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-start gap-5 rounded-cg-md border border-cg-line bg-cg-tint p-4">
      <Qr text={state.url} />
      <div className="flex min-w-[14rem] flex-1 flex-col gap-2">
        <p className="text-small text-cg-muted-strong">
          Scan the code with the phone's camera. Or copy the link and open it on the phone: on an iPhone, open it from the app on the
          home screen.
        </p>
        <input
          aria-label="Pairing link"
          className="select-all rounded-cg-md border border-cg-line bg-cg-panel px-2 py-1 font-mono text-small text-cg-ink"
          onFocus={(event) => event.currentTarget.select()}
          readOnly
          value={state.url}
        />
        <div className="flex items-center gap-2">
          <Button
            onClick={() => {
              void navigator.clipboard.writeText(state.url).then(() => setCopied(true));
            }}
            size="sm"
          >
            {copied ? "Link copied" : "Copy link"}
          </Button>
          <Button onClick={() => void send({ cmd: "cancelPairing" })} size="sm" variant="quiet">
            Cancel
          </Button>
        </div>
        <p aria-live="polite" className="text-small text-cg-muted-strong">
          {seconds > 0 ? `Works once, for ${seconds} more seconds. Anyone who has it can ask to pair, so share it with no one.` : "This link has expired."}
        </p>
      </div>
    </div>
  );
}

function when(time: number | null): string {
  if (!time) {
    return "never connected";
  }
  return `last seen ${new Date(time).toLocaleString()}`;
}

export function RemoteSettings() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [state, setState] = useState<HostState | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    invoke<boolean>("remote_enabled")
      .then((value) => live && setEnabled(value))
      .catch((error: unknown) => live && setProblem(String(error)));
    const stop = listen<HostState>(STATE_EVENT, ({ payload }) => live && setState(payload));
    return () => {
      live = false;
      void stop.then((unlisten) => unlisten());
    };
  }, []);

  // The window that keeps the connection needs a moment to start: ask until it answers.
  useEffect(() => {
    if (!enabled || state) {
      return;
    }
    void send({ cmd: "state" });
    const timer = setInterval(() => void send({ cmd: "state" }), 700);
    return () => clearInterval(timer);
  }, [enabled, state]);

  const toggle = useCallback(async (on: boolean) => {
    setProblem(null);
    setEnabled(on);
    if (!on) {
      setState(null);
    }
    try {
      await invoke("remote_set_enabled", { on });
    } catch (error) {
      setEnabled(!on);
      setProblem(String(error));
    }
  }, []);

  const storageNote =
    state?.keyStorage === "keychain"
      ? "Host keys stored in macOS Keychain."
      : state?.keyStorage === "dpapi"
        ? "Host keys protected by Windows DPAPI."
        : state?.keyStorage === "file"
          ? "Host keys kept in a private file only you can read, left out of backups."
          : null;

  const line = !enabled
    ? null
    : !state
      ? "Starting…"
      : state.signaling === "open"
        ? `Reachable from your paired phones.${storageNote ? ` ${storageNote}` : ""}`
        : state.signaling === "connecting"
          ? "Connecting to the introduction server…"
          : "Not reachable: check this computer's internet connection.";

  return (
    <div className="flex flex-col">
      <SettingRow
        below={
          problem ? (
            <p className="text-small text-cg-red" role="alert">
              {problem}
            </p>
          ) : line ? (
            <p aria-live="polite" className="text-small text-cg-muted-strong">
              {line}
            </p>
          ) : null
        }
        hint="Follow and steer your chats from a paired phone: read what the agents do, answer their questions, approve what they ask to run, and start new chats. Ataraxia has to stay open on this computer. Everything between the two is encrypted end to end with keys that quantum computers cannot break, and goes straight from phone to computer whenever the network allows it. Every request that changes something is signed by a key that only that phone holds."
        title="Allow remote access"
      >
        <Toggle hideLabel isDisabled={enabled === null} isSelected={enabled === true} label="Allow remote access" onChange={(value) => void toggle(value)} />
      </SettingRow>

      {enabled && state ? (
        <>
          <SettingRow
            below={state.pairing ? <Pairing state={state.pairing} /> : null}
            hint={`The phone opens ${SERVER.replace("https://", "")}, which can be added to its home screen like an app. A pairing link works once and lasts five minutes, and you confirm the phone here with six digits.`}
            title="Pair a phone"
          >
            {state.pairing ? null : (
              <Button disabled={state.signaling !== "open"} onClick={() => void send({ cmd: "startPairing" })} variant="primary">
                Pair a phone
              </Button>
            )}
          </SettingRow>

          <SettingRow
            below={
              state.devices.length === 0 ? null : (
                <ul className="flex flex-col divide-y divide-cg-line rounded-cg-md border border-cg-line">
                  {state.devices.map((device) => {
                    const live = state.connections.find((connection) => connection.id === device.id);
                    return (
                      <li className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5" key={device.id}>
                        <div className="min-w-0">
                          <p className="truncate text-ui text-cg-ink">{device.name}</p>
                          <p className="text-small text-cg-muted-strong">
                            {live ? `Connected, ${live.kind === "p2p" ? "directly" : "through the relay"}` : when(device.lastSeenAt)}
                          </p>
                          <p className={`text-small ${device.hardwareVault ? "text-cg-muted-strong" : "text-cg-red"}`}>
                            {device.hardwareVault ? "Key sealed by the phone's passkey" : "Key protected by the browser only"}
                            {device.syncedPasskey ? ", passkey synced" : ""}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Select
                            label={`What ${device.name} may do`}
                            onChange={(level) => void send({ cmd: "setLevel", id: device.id, level })}
                            value={device.maxLevel}
                          />
                          {device.maxLevel === 2 && (
                            <Toggle
                              label="Full desktop including files and shell"
                              isSelected={device.desktop === true}
                              onChange={(enabled) => void send({ cmd: "desktop", id: device.id, enabled })}
                            />
                          )}
                          {removing === device.id ? (
                            <>
                              <span className="text-small text-cg-muted-strong">Remove this phone?</span>
                              <Button
                                onClick={() => {
                                  setRemoving(null);
                                  void send({ cmd: "revoke", id: device.id });
                                }}
                                size="sm"
                                variant="danger"
                              >
                                Remove
                              </Button>
                              <Button onClick={() => setRemoving(null)} size="sm" variant="quiet">
                                Keep
                              </Button>
                            </>
                          ) : (
                            <Button aria-label={`Remove ${device.name}`} onClick={() => setRemoving(device.id)} size="sm" variant="quiet">
                              Remove
                            </Button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )
            }
            hint={
              state.devices.length === 0
                ? "No phone is paired yet."
                : "A removed phone is disconnected at once, and must pair again with a new link. An unlocked phone can approve requests without another biometric prompt."
            }
            title="Paired phones"
          >
            {null}
          </SettingRow>
        </>
      ) : null}
    </div>
  );
}

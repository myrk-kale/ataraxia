import { BrowserAuthenticator, pairingUrl, parsePairingLink, type PairingLink } from "@ataraxia/remote-core";
import { ShieldAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { useConnection } from "../lib/connection";
import { guessDeviceName } from "../lib/format";
import { clearPairingLink, hadInvalidPairingLink, peekPairingLink } from "../lib/pairingLink";
import { AtaraxiaMark, Button, Loader, Notice } from "../ui/primitives";

type Step =
  | { kind: "form" }
  | { kind: "credential" }
  | { kind: "tap" }
  | { kind: "finding" }
  | { kind: "approval"; sas: string };

function isStandalone(): boolean {
  return (
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    matchMedia("(display-mode: standalone)").matches
  );
}

/** iPhones keep a home-screen app's storage apart from Safari's, so a phone paired in a browser tab is a stranger to the app. */
function inIosTab(): boolean {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  return ios && !isStandalone();
}

function Card({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-full w-full items-center justify-center bg-canvas px-4 py-8 safe-top safe-bottom">
      <div className="w-full max-w-[440px] rounded-lg border border-line bg-panel p-6 shadow-pop sm:p-8">
        <div className="mb-6 flex items-center gap-2.5">
          <AtaraxiaMark size={26} />
          <span className="text-[15px] font-semibold tracking-[-0.01em] text-ink">Ataraxia</span>
        </div>
        {children}
      </div>
    </main>
  );
}

export function Pair() {
  const { client, refresh } = useConnection();
  const [link, setLink] = useState<PairingLink | null>(() => peekPairingLink());
  const [invalidLink, setInvalidLink] = useState<boolean>(() => hadInvalidPairingLink());
  const [showPaste, setShowPaste] = useState(false);
  const [typed, setTyped] = useState("");
  const [name, setName] = useState(guessDeviceName());
  const [step, setStep] = useState<Step>({ kind: "form" });
  const [error, setError] = useState<string | null>(null);
  const [here, setHere] = useState(false);
  const [copied, setCopied] = useState(false);
  const [available, setAvailable] = useState<boolean | null>(null);
  const tab = inIosTab() && !here;
  const standalone = isStandalone();

  useEffect(() => {
    void BrowserAuthenticator.available().then(setAvailable);
  }, []);

  useEffect(() => {
    const changed = () => {
      const hash = location.hash;
      if (!hash || hash === "#" || hash.startsWith("#/")) {
        return;
      }
      const next = parsePairingLink(hash);
      history.replaceState(null, "", location.pathname + location.search);
      if (next) {
        setLink(next);
        setInvalidLink(false);
        setError(null);
      } else {
        setInvalidLink(true);
      }
    };
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);

  function take(text: string) {
    setTyped(text);
    const trimmed = text.trim();
    if (!trimmed) {
      setError(null);
      return;
    }
    const read = parsePairingLink(trimmed);
    if (read) {
      setLink(read);
      setInvalidLink(false);
      setShowPaste(false);
      setError(null);
    } else {
      setError("Invalid or incomplete pairing link.");
    }
  }

  async function pasteFromClipboard() {
    setError(null);
    try {
      const text = await navigator.clipboard.readText();
      const read = parsePairingLink(text.trim());
      if (read) {
        setLink(read);
        setInvalidLink(false);
        setShowPaste(false);
        return;
      }
      setShowPaste(true);
      setError("Clipboard does not contain a valid pairing link.");
    } catch {
      setShowPaste(true);
    }
  }

  async function pair() {
    setError(null);
    if (!link) {
      setError("Paste the pairing link from Ataraxia on your computer.");
      return;
    }
    if (available === false) {
      setError(
        "This device cannot create a passkey in this browser. Turn on a screen lock with biometrics or PIN, then open this page again.",
      );
      return;
    }
    setStep({ kind: "credential" });
    try {
      await client.setDeviceName(name);
      await client.pair(link, (progress) => {
        if (progress.step === "approval") {
          setStep({ kind: "approval", sas: progress.sas });
        } else if (progress.step === "tap") {
          setStep({ kind: "tap" });
        } else if (progress.step === "finding") {
          setStep({ kind: "finding" });
        }
      });
      clearPairingLink();
      refresh();
      void client.connect();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Pairing failed.");
      setStep({ kind: "form" });
    }
  }

  async function copyLink() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(pairingUrl(location.origin, link));
      setCopied(true);
    } catch {
      setError("The link could not be copied. Copy it again from your computer.");
    }
  }

  if (step.kind === "credential") {
    return (
      <Card>
        <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-ink">Confirm it is you</h1>
        <p className="mt-2 text-[14px] text-muted-strong">
          Your device is creating a passkey and sealing a post-quantum signing key with your biometrics. It never leaves this device.
        </p>
        <div className="mt-6">
          <Loader label="Creating key" />
        </div>
      </Card>
    );
  }

  if (step.kind === "tap") {
    return (
      <Card>
        <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-ink">One more confirmation</h1>
        <p className="mt-2 text-[14px] text-muted-strong">
          Verify once more to seal your signing key with the passkey.
        </p>
        <Button variant="primary" className="mt-6 w-full" onClick={() => client.continuePairing()}>
          Confirm
        </Button>
      </Card>
    );
  }

  if (step.kind === "finding") {
    return (
      <Card>
        <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-ink">Looking for your computer…</h1>
        <p className="mt-2 text-[14px] text-muted-strong">
          Verifying the host identity pinned in your pairing link.
        </p>
        <div className="mt-6">
          <Loader label="Connecting" />
        </div>
      </Card>
    );
  }

  if (step.kind === "approval") {
    return (
      <Card>
        <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-ink">Approve on your computer</h1>
        <p className="mt-2 text-[14px] text-muted-strong">
          Confirm this device in Ataraxia Settings only if the exact same six digits appear there.
        </p>
        <div className="my-6 rounded-md border border-line bg-tint py-5 text-center">
          <p
            aria-label={`Confirmation number ${step.sas}`}
            className="font-mono text-[38px] font-semibold tracking-[0.18em] text-ink tabular-nums"
          >
            {step.sas}
          </p>
        </div>
        <div className="flex items-center justify-center gap-2 text-[13px] text-muted" role="status">
          Waiting for approval…
        </div>
      </Card>
    );
  }

  if (tab && link) {
    return (
      <Card>
        <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-ink">Add Ataraxia to Home Screen</h1>
        <p className="mt-2 text-[14px] text-muted-strong">
          On iPhone, a home-screen app keeps separate storage from Safari. Pair from the installed app so your key stays with it.
        </p>
        <ol className="mt-4 list-decimal space-y-2 pl-5 text-[14px] text-ink">
          <li>Copy the pairing link below.</li>
          <li>Tap Share, then “Add to Home Screen”.</li>
          <li>Open Ataraxia from your home screen and paste the link.</li>
        </ol>
        <Button variant="primary" className="mt-6 w-full" onClick={() => void copyLink()}>
          {copied ? "Link copied" : "Copy pairing link"}
        </Button>
        {error ? (
          <div className="mt-4">
            <Notice tone="error" title="Could not copy">
              {error}
            </Notice>
          </div>
        ) : null}
        <button
          type="button"
          className="mt-5 block w-full text-center text-[13px] text-muted underline hover:text-ink"
          onClick={() => setHere(true)}
        >
          Pair in Safari instead (may expire after 7 days unused)
        </button>
      </Card>
    );
  }

  if (!link) {
    return (
      <Card>
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-danger/25 bg-danger-soft text-danger">
            <ShieldAlert className="h-5 w-5" aria-hidden />
          </div>
          <div className="min-w-0">
            <p className="font-mono text-[11px] font-medium uppercase tracking-[0.06em] text-danger">
              401 · Access denied
            </p>
            <h1 className="mt-0.5 text-[20px] font-semibold tracking-[-0.02em] text-ink">
              Authentication required
            </h1>
          </div>
        </div>
        <div className="mt-5">
          <Notice tone="error" title={invalidLink ? "Invalid pairing link" : "Device not authorized"}>
            {invalidLink
              ? "The pairing link is invalid or incomplete. Generate a new one in Ataraxia on your computer."
              : "This browser is not paired with an Ataraxia computer and no valid pairing code was provided."}
          </Notice>
        </div>
        <p className="mt-4 text-[13.5px] leading-relaxed text-muted-strong">
          To access your workspace remotely, open Ataraxia on your computer, go to{" "}
          <span className="font-medium text-ink">Settings → Remote</span>, and scan the QR code or open the generated pairing link.
        </p>
        {standalone ? (
          <div className="mt-5 space-y-3 border-t border-line pt-5">
            {showPaste ? (
              <label className="block">
                <span className="text-[13px] font-semibold text-muted-strong">Pairing link</span>
                <textarea
                  value={typed}
                  onChange={(event) => take(event.target.value)}
                  autoCapitalize="off"
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  rows={3}
                  placeholder="https://remote.useataraxia.com/#v=1&s=…"
                  className="mt-1.5 block w-full rounded-md border border-line-strong bg-panel px-3 py-2.5 font-mono text-[12.5px] text-ink placeholder:text-muted"
                />
              </label>
            ) : (
              <Button variant="secondary" className="w-full" onClick={() => void pasteFromClipboard()}>
                Paste pairing link
              </Button>
            )}
            {error ? (
              <Notice tone="error" title="Could not read link">
                {error}
              </Notice>
            ) : null}
          </div>
        ) : null}
      </Card>
    );
  }

  return (
    <Card>
      <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-ink">Connect to your computer</h1>
      <p className="mt-2 text-[14px] text-muted-strong">
        Your computer is waiting. Name this device, then verify with your biometrics.
      </p>
      <form
        className="mt-6 space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void pair();
        }}
      >
        <label className="block">
          <span className="text-[13px] font-semibold text-muted-strong">Device name</span>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={64}
            className="mt-1.5 block min-h-11 w-full rounded-md border border-line-strong bg-panel px-3 text-[14px] text-ink"
          />
        </label>
        {error ? (
          <Notice tone="error" title="Could not pair">
            {error}
          </Notice>
        ) : null}
        <Button type="submit" variant="primary" className="w-full">
          Pair device
        </Button>
      </form>
      <p className="mt-5 text-[12.5px] leading-relaxed text-muted">
        Links work once for five minutes. Traffic is encrypted end to end with X25519 + ML-KEM-768 and signed with your passkey and ML-DSA-65.
      </p>
    </Card>
  );
}

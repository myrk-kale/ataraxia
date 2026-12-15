import { Check, Code2, Copy, Download, Eye, FileText, FileWarning, Image as ImageIcon, Maximize2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cachedMermaidSvg, renderMermaidSvg, useThemeSignal } from "../../../desktop/src/chat/MermaidFallback";
import { useQuiet } from "../../../desktop/src/chat/diagram/hooks";
import { parseObjectBlock } from "../../../desktop/src/chat/objectSpec";
import { prepareSvg, svgDataUrl, svgTheme, type PreparedSvg } from "../../../desktop/src/chat/svg/prepare";
import { useConnection } from "../lib/connection";

const SETTLE_MS = 350;

function base64ToBytes(encoded: string): Uint8Array<ArrayBuffer> {
  const binary = atob(encoded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function base64ToUtf8(encoded: string): string {
  return new TextDecoder().decode(base64ToBytes(encoded));
}

function downloadBytes(bytes: Uint8Array<ArrayBuffer>, mime: string, name: string) {
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function BlockCopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  return (
    <button
      type="button"
      aria-label={copied ? "Copied" : label}
      onClick={() => void copy()}
      className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-muted-strong transition-colors hover:bg-tint hover:text-ink active:scale-95"
    >
      {copied ? <Check aria-hidden="true" className="size-3.5 text-green" /> : <Copy aria-hidden="true" className="size-3.5" />}
      <span>{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}

function ExpandModal({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);

  return (
    <dialog
      ref={dialog}
      aria-label={title}
      className="m-auto h-[92dvh] w-[96vw] max-w-[1100px] overflow-hidden rounded-3xl border border-line bg-panel p-0 text-ink shadow-pop backdrop:bg-black/60 backdrop:backdrop-blur-sm"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      {open ? (
        <div className="flex h-full flex-col">
          <div className="flex flex-none items-center justify-between gap-3 border-b border-line bg-panel px-4 py-3">
            <h2 className="min-w-0 truncate text-[15px] font-semibold text-ink">{title}</h2>
            <button
              type="button"
              aria-label="Close"
              onClick={onClose}
              className="grid size-9 shrink-0 place-items-center rounded-full text-muted-strong hover:bg-tint hover:text-ink active:scale-95"
            >
              <X aria-hidden="true" className="size-4" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-auto p-3 sm:p-5">{children}</div>
        </div>
      ) : null}
    </dialog>
  );
}

function BlockShell({
  label,
  actions,
  children,
  note,
}: {
  label: string;
  actions?: ReactNode;
  children: ReactNode;
  note?: string;
}) {
  return (
    <figure aria-label={label} className="my-3 overflow-hidden rounded-2xl border border-line bg-panel shadow-lift">
      <div className="flex min-h-10 items-center justify-between gap-2 border-b border-line bg-tint/60 px-3 py-1">
        <span className="min-w-0 truncate text-[12px] font-semibold text-muted-strong">{label}</span>
        <div className="flex shrink-0 items-center gap-0.5">{actions}</div>
      </div>
      {children}
      {note ? (
        <figcaption className="border-t border-line bg-tint/40 px-3 py-2 text-[12px] text-muted-strong" role="note">
          {note}
        </figcaption>
      ) : null}
    </figure>
  );
}

function oneLine(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.split("\n").find((line) => line.trim() !== "")?.trim() ?? "unknown error";
}

/** Fenced `mermaid` block: lazy-loads mermaid in strict mode with theme tokens, Code toggle, and fullscreen view. */
export function MermaidBlock({ source }: { source: string }) {
  const theme = useThemeSignal();
  const [svg, setSvg] = useState<string | null>(() => cachedMermaidSvg(source));
  const [failure, setFailure] = useState<string | null>(null);
  const [showCode, setShowCode] = useState(false);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    const known = cachedMermaidSvg(source);
    if (known !== null) {
      setSvg(known);
      setFailure(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      renderMermaidSvg(source).then(
        (drawn) => {
          if (!cancelled) {
            setSvg(drawn);
            setFailure(null);
          }
        },
        (error: unknown) => {
          if (!cancelled) {
            setFailure(oneLine(error));
          }
        },
      );
    }, SETTLE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [source, theme]);

  if (showCode || svg === null || failure !== null) {
    return (
      <BlockShell
        label="Mermaid"
        note={failure ? `Could not draw this diagram: ${failure}` : undefined}
        actions={
          <>
            {svg && !failure ? (
              <button
                type="button"
                onClick={() => setShowCode(false)}
                className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-muted-strong hover:bg-tint hover:text-ink"
              >
                <Eye aria-hidden="true" className="size-3.5" />
                Diagram
              </button>
            ) : null}
            <BlockCopyButton text={source} label="Copy Mermaid source" />
          </>
        }
      >
        <pre className="!my-0 !rounded-none !border-0">
          <code>{source}</code>
        </pre>
      </BlockShell>
    );
  }

  return (
    <>
      <BlockShell
        label="Mermaid"
        actions={
          <>
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-muted-strong hover:bg-tint hover:text-ink"
            >
              <Maximize2 aria-hidden="true" className="size-3.5" />
              Expand
            </button>
            <button
              type="button"
              onClick={() => setShowCode(true)}
              className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-muted-strong hover:bg-tint hover:text-ink"
            >
              <Code2 aria-hidden="true" className="size-3.5" />
              Code
            </button>
            <BlockCopyButton text={source} label="Copy Mermaid source" />
          </>
        }
      >
        <div
          className="flex justify-center overflow-x-auto p-3 sm:p-4 [&_svg]:h-auto [&_svg]:max-w-full"
          // Mermaid rendered with securityLevel: "strict"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      </BlockShell>
      <ExpandModal open={expanded} title="Mermaid diagram" onClose={() => setExpanded(false)}>
        <div
          className="flex min-h-full items-center justify-center overflow-auto [&_svg]:h-auto [&_svg]:max-w-none"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      </ExpandModal>
    </>
  );
}

const SVG_CACHE_LIMIT = 40;
const svgCache = new Map<string, PreparedSvg>();

function prepareCachedSvg(source: string): PreparedSvg {
  const root = getComputedStyle(document.documentElement);
  const theme = svgTheme((name) => root.getPropertyValue(name));
  const key = `${JSON.stringify(theme)}|${source}`;
  const known = svgCache.get(key);
  if (known) {
    svgCache.delete(key);
    svgCache.set(key, known);
    return known;
  }
  const made = prepareSvg(source, theme);
  svgCache.set(key, made);
  if (svgCache.size > SVG_CACHE_LIMIT) {
    const oldest = svgCache.keys().next().value;
    if (oldest !== undefined) svgCache.delete(oldest);
  }
  return made;
}

/** Fenced `svg` block: sanitised and themed via desktop's `prepareSvg`, shown safely as an `<img>`. */
export function SvgBlock({ source }: { source: string }) {
  const theme = useThemeSignal();
  const quiet = useQuiet(source, SETTLE_MS);
  const result = useMemo(() => prepareCachedSvg(source), [source, theme]);
  const [showCode, setShowCode] = useState(false);
  const [expanded, setExpanded] = useState(false);

  if (!result.ok) {
    if (!quiet) {
      return (
        <figure aria-label="Drawing in progress" className="my-3" role="status">
          <div className="grid h-36 place-items-center rounded-2xl border border-dashed border-line-strong bg-tint/40 text-[13px] text-muted-strong">
            Drawing SVG…
          </div>
        </figure>
      );
    }
    return (
      <BlockShell
        label="SVG"
        note={`Could not draw this SVG: ${result.reason}.`}
        actions={<BlockCopyButton text={source} label="Copy SVG source" />}
      >
        <pre className="!my-0 !rounded-none !border-0">
          <code>{source}</code>
        </pre>
      </BlockShell>
    );
  }

  const label = result.title || "SVG";
  const url = svgDataUrl(result.markup);

  if (showCode) {
    return (
      <BlockShell
        label={label}
        actions={
          <>
            <button
              type="button"
              onClick={() => setShowCode(false)}
              className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-muted-strong hover:bg-tint hover:text-ink"
            >
              <ImageIcon aria-hidden="true" className="size-3.5" />
              Image
            </button>
            <BlockCopyButton text={result.source} label="Copy SVG source" />
          </>
        }
      >
        <pre className="!my-0 !rounded-none !border-0">
          <code>{result.source}</code>
        </pre>
      </BlockShell>
    );
  }

  return (
    <>
      <BlockShell
        label={label}
        actions={
          <>
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-muted-strong hover:bg-tint hover:text-ink"
            >
              <Maximize2 aria-hidden="true" className="size-3.5" />
              Expand
            </button>
            <button
              type="button"
              onClick={() => setShowCode(true)}
              className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-muted-strong hover:bg-tint hover:text-ink"
            >
              <Code2 aria-hidden="true" className="size-3.5" />
              Code
            </button>
            <BlockCopyButton text={result.source} label="Copy SVG source" />
          </>
        }
      >
        <div className="flex justify-center overflow-hidden p-3">
          <img
            alt={result.description ? `${label}. ${result.description}` : label}
            className="h-auto max-w-full"
            height={result.height}
            src={url}
            style={{ aspectRatio: `${result.width} / ${result.height}` }}
            width={result.width}
          />
        </div>
      </BlockShell>
      <ExpandModal open={expanded} title={label} onClose={() => setExpanded(false)}>
        <div className="flex h-full items-center justify-center">
          <img
            alt={result.description ? `${label}. ${result.description}` : label}
            className="max-h-full max-w-full object-contain"
            src={url}
          />
        </div>
      </ExpandModal>
    </>
  );
}

function wrapHtmlForPreview(source: string): string {
  const trimmed = source.trim();
  if (/^<!doctype\b/i.test(trimmed) || /^<html\b/i.test(trimmed)) {
    return source;
  }
  const root = typeof document !== "undefined" ? getComputedStyle(document.documentElement) : null;
  const bg = root?.getPropertyValue("--cg-panel").trim() || "#ffffff";
  const fg = root?.getPropertyValue("--cg-ink").trim() || "#232522";
  const font = root?.getPropertyValue("--font-sans").trim() || "system-ui, -apple-system, sans-serif";
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;padding:12px;background:${bg};color:${fg};font-family:${font};box-sizing:border-box;}*,*::before,*::after{box-sizing:inherit;}</style></head><body>${source}</body></html>`;
}

function looksLikeRenderableHtml(source: string): boolean {
  return /<(?:!doctype|html|head|body|div|section|article|main|header|footer|nav|table|ul|ol|p|h[1-6]|form|button|figure|svg|style|canvas)\b/i.test(
    source,
  );
}

/** Fenced `html` block: renders safely inside a zero-script sandboxed iframe with instant toggle to Code. */
export function HtmlBlock({ source }: { source: string }) {
  const theme = useThemeSignal();
  const quiet = useQuiet(source, SETTLE_MS);
  const renderable = looksLikeRenderableHtml(source);
  const [mode, setMode] = useState<"preview" | "code">(() => (renderable ? "preview" : "code"));
  const [expanded, setExpanded] = useState(false);

  const srcDoc = useMemo(() => wrapHtmlForPreview(source), [source, theme]);

  if (mode === "code" || !renderable) {
    return (
      <BlockShell
        label="HTML"
        actions={
          <>
            {renderable ? (
              <button
                type="button"
                onClick={() => setMode("preview")}
                className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-muted-strong hover:bg-tint hover:text-ink"
              >
                <Eye aria-hidden="true" className="size-3.5" />
                Preview
              </button>
            ) : null}
            <BlockCopyButton text={source} label="Copy HTML" />
          </>
        }
      >
        <pre className="!my-0 !rounded-none !border-0">
          <code>{source}</code>
        </pre>
      </BlockShell>
    );
  }

  if (!quiet && source.length < 40) {
    return (
      <figure aria-label="HTML preview loading" className="my-3" role="status">
        <div className="grid h-32 place-items-center rounded-2xl border border-dashed border-line-strong bg-tint/40 text-[13px] text-muted-strong">
          Rendering HTML…
        </div>
      </figure>
    );
  }

  return (
    <>
      <BlockShell
        label="HTML Preview"
        actions={
          <>
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-muted-strong hover:bg-tint hover:text-ink"
            >
              <Maximize2 aria-hidden="true" className="size-3.5" />
              Expand
            </button>
            <button
              type="button"
              onClick={() => setMode("code")}
              className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-muted-strong hover:bg-tint hover:text-ink"
            >
              <Code2 aria-hidden="true" className="size-3.5" />
              Code
            </button>
            <BlockCopyButton text={source} label="Copy HTML" />
          </>
        }
      >
        <iframe
          sandbox=""
          title="HTML preview"
          srcDoc={srcDoc}
          className="block h-[360px] w-full border-0 bg-panel"
        />
      </BlockShell>
      <ExpandModal open={expanded} title="HTML Preview" onClose={() => setExpanded(false)}>
        <iframe sandbox="" title="HTML preview" srcDoc={srcDoc} className="block h-full w-full rounded-xl border border-line bg-panel" />
      </ExpandModal>
    </>
  );
}

function shareIdFromUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    const match = /^\/f\/([0-9a-f]{64})\/[^/]+$/i.exec(parsed.pathname);
    return match?.[1]?.toLowerCase() ?? null;
  } catch {
    return null;
  }
}

type LoadedFile = {
  name: string;
  mime: string;
  bytes: Uint8Array<ArrayBuffer>;
  blobUrl: string;
  htmlText?: string;
};

/**
 * Fenced `object` block: fetches a file offered on Ataraxia's local file server over the encrypted
 * remote RPC (`file.read`), then renders HTML (sandboxed), images, PDFs, audio/video, or download.
 */
export function ObjectBlock({ source }: { source: string }) {
  const { call, status } = useConnection();
  const callRef = useRef(call);
  callRef.current = call;
  const quiet = useQuiet(source, SETTLE_MS);
  const parsed = useMemo(() => parseObjectBlock(source), [source]);
  const [loaded, setLoaded] = useState<LoadedFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);

  const shareId = parsed.ok ? shareIdFromUrl(parsed.spec.url) : null;
  const connected = status.kind === "connected";

  useEffect(() => {
    if (!shareId || !connected) {
      return;
    }
    let live = true;
    let createdUrl: string | null = null;
    setError(null);
    callRef.current("file.read", { id: shareId }).then(
      (file) => {
        if (!live) return;
        const mime = file.mime.split(";")[0]?.trim().toLowerCase() || "application/octet-stream";
        const bytes = base64ToBytes(file.data);
        createdUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
        const htmlText = mime === "text/html" ? base64ToUtf8(file.data) : undefined;
        setLoaded({ name: file.name, mime, bytes, blobUrl: createdUrl, htmlText });
      },
      (reason: unknown) => {
        if (!live) return;
        const message = reason instanceof Error ? reason.message : "Could not load this file.";
        setError(
          /Unknown request/i.test(message)
            ? "Update Ataraxia on your computer to view shared files remotely."
            : message,
        );
      },
    );
    return () => {
      live = false;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [connected, shareId]);

  if (!parsed.ok) {
    if (!quiet) {
      return (
        <figure aria-label="File in progress" className="my-3" role="status">
          <div className="grid h-24 place-items-center rounded-2xl border border-dashed border-line-strong bg-tint/40 text-[13px] text-muted-strong">
            File…
          </div>
        </figure>
      );
    }
    return (
      <BlockShell label="Shared file" note={`Could not show this file: ${parsed.reason}.`}>
        <pre className="!my-0 !rounded-none !border-0">
          <code>{source}</code>
        </pre>
      </BlockShell>
    );
  }

  const { spec } = parsed;
  const effectiveMime = loaded?.mime ?? spec.type;
  const isHtml = effectiveMime === "text/html";
  const isImage = effectiveMime.startsWith("image/");
  const isPdf = effectiveMime === "application/pdf";
  const isVideo = effectiveMime.startsWith("video/");
  const isAudio = effectiveMime.startsWith("audio/");
  const canExpand = Boolean(loaded && (isHtml || isImage || isPdf));

  return (
    <>
      <BlockShell
        label={spec.title}
        actions={
          <>
            {canExpand ? (
              <button
                type="button"
                onClick={() => setExpanded(true)}
                className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-muted-strong hover:bg-tint hover:text-ink"
              >
                <Maximize2 aria-hidden="true" className="size-3.5" />
                Expand
              </button>
            ) : null}
            {loaded ? (
              <button
                type="button"
                onClick={() => downloadBytes(loaded.bytes, loaded.mime, loaded.name)}
                className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-muted-strong hover:bg-tint hover:text-ink"
              >
                <Download aria-hidden="true" className="size-3.5" />
                Download
              </button>
            ) : null}
          </>
        }
      >
        {error ? (
          <div className="flex items-center gap-2.5 px-3.5 py-3 text-[13px] text-muted-strong">
            <FileWarning aria-hidden="true" className="size-4 shrink-0 text-amber" />
            <span>{error}</span>
          </div>
        ) : !loaded ? (
          <div role="status" className="grid h-28 place-items-center text-[13px] text-muted">
            Loading {spec.title}…
          </div>
        ) : isHtml && loaded.htmlText !== undefined ? (
          <iframe
            sandbox=""
            title={spec.title}
            srcDoc={loaded.htmlText}
            style={{ height: spec.height }}
            className="block w-full border-0 bg-panel"
          />
        ) : isImage ? (
          <div className="flex justify-center p-3">
            <img src={loaded.blobUrl} alt={spec.title} className="max-h-[480px] max-w-full rounded-xl object-contain" />
          </div>
        ) : isPdf ? (
          <iframe
            title={spec.title}
            src={loaded.blobUrl}
            style={{ height: spec.height }}
            className="block w-full border-0 bg-panel"
          />
        ) : isVideo ? (
          <video controls src={loaded.blobUrl} className="block max-h-[480px] w-full bg-black" />
        ) : isAudio ? (
          <div className="p-3">
            <audio controls src={loaded.blobUrl} className="w-full" />
          </div>
        ) : (
          <div className="flex items-center justify-between gap-3 px-3.5 py-3 text-[13px] text-muted-strong">
            <span className="flex min-w-0 items-center gap-2">
              <FileText aria-hidden="true" className="size-4 shrink-0 text-muted" />
              <span className="truncate font-medium text-ink">{loaded.name}</span>
              <span className="shrink-0 font-mono text-[11.5px] text-muted">{loaded.mime}</span>
            </span>
          </div>
        )}
      </BlockShell>

      {canExpand && loaded ? (
        <ExpandModal open={expanded} title={spec.title} onClose={() => setExpanded(false)}>
          {isHtml && loaded.htmlText !== undefined ? (
            <iframe sandbox="" title={spec.title} srcDoc={loaded.htmlText} className="block h-full w-full rounded-xl border border-line bg-panel" />
          ) : isImage ? (
            <div className="flex h-full items-center justify-center">
              <img src={loaded.blobUrl} alt={spec.title} className="max-h-full max-w-full object-contain" />
            </div>
          ) : (
            <iframe title={spec.title} src={loaded.blobUrl} className="block h-full w-full rounded-xl border border-line bg-panel" />
          )}
        </ExpandModal>
      ) : null}
    </>
  );
}

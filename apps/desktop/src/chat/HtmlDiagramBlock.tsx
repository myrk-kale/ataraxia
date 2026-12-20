import { Code2, Eye, Maximize2 } from "lucide-react";
import { useState } from "react";
import { Dialog } from "../ui/Overlay";
import { CopyButton } from "./CopyButton";

const TOOL_CLASS =
  "flex items-center gap-1 rounded-cg-sm border border-cg-line-strong bg-cg-panel px-2 py-1 text-chat-small text-cg-muted-strong hover:text-cg-ink focus-visible:outline-2 focus-visible:outline-cg-accent";

/**
 * Renders a fenced `html` diagram inside a fully sandboxed iframe (`sandbox=""` — no scripts,
 * no same-origin access, no navigation) for Plan & Execute visual explanations.
 */
export function HtmlDiagramBlock({ source }: { source: string }) {
  const [showCode, setShowCode] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const srcDoc = `<!doctype html><html><head><meta charset="utf-8"><style>
    :root { color-scheme: light dark; font-family: system-ui, -apple-system, sans-serif; }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 14px; background: transparent; color: #232522; font-size: 13px; line-height: 1.5; }
    @media (prefers-color-scheme: dark) { body { color: #e8e9e6; } }
  </style></head><body>${source}</body></html>`;

  if (showCode) {
    return (
      <figure aria-label="HTML diagram source" className="group/copy relative my-2">
        <div className="absolute top-1.5 right-1.5 z-10 flex gap-1.5">
          <button className={TOOL_CLASS} type="button" onClick={() => setShowCode(false)}>
            <Eye aria-hidden="true" size={12} />
            Preview
          </button>
          <CopyButton inline read={() => ({ text: source })} what="HTML" />
        </div>
        <pre className="overflow-x-auto rounded-cg-md bg-cg-tint p-4.5 pr-36 font-mono text-chat-small leading-[1.95]">
          <code>{source}</code>
        </pre>
      </figure>
    );
  }

  return (
    <figure aria-label="HTML diagram" className="group/copy relative my-2">
      <div className="absolute top-1.5 right-1.5 z-10 flex gap-1.5 opacity-0 group-focus-within/copy:opacity-100 group-hover/copy:opacity-100">
        <button className={TOOL_CLASS} type="button" onClick={() => setExpanded(true)}>
          <Maximize2 aria-hidden="true" size={12} />
          Expand
        </button>
        <button className={TOOL_CLASS} type="button" onClick={() => setShowCode(true)}>
          <Code2 aria-hidden="true" size={12} />
          Code
        </button>
        <CopyButton inline read={() => ({ text: source })} what="HTML" />
      </div>
      <div className="overflow-hidden rounded-cg-md border border-cg-line bg-cg-panel">
        <iframe
          className="block h-64 w-full border-0 bg-transparent"
          referrerPolicy="no-referrer"
          sandbox=""
          srcDoc={srcDoc}
          title="Plan HTML diagram"
        />
      </div>
      <Dialog
        className="m-auto flex h-[88vh] w-[92vw] max-w-none flex-col p-4"
        isOpen={expanded}
        label="HTML diagram"
        size="full"
        onClose={() => setExpanded(false)}
      >
        <iframe
          className="h-full w-full flex-1 border-0 bg-transparent"
          referrerPolicy="no-referrer"
          sandbox=""
          srcDoc={srcDoc}
          title="Plan HTML diagram (fullscreen)"
        />
      </Dialog>
    </figure>
  );
}

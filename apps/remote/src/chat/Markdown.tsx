import { Check, Copy } from "lucide-react";
import { isValidElement, memo, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { codeText, languageOf, tableCopy, writeClipboard } from "../../../desktop/src/chat/markdownCopy";
import { HtmlBlock, MermaidBlock, ObjectBlock, SvgBlock } from "./RichBlocks";

function safeHref(href: string | undefined): string | null {
  if (!href) {
    return null;
  }
  const trimmed = href.trim();
  if (trimmed.startsWith("#")) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "mailto:") {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false);

  const code = isValidElement<{ className?: string; children?: unknown }>(children) ? children.props : null;
  const lang = code ? languageOf(code.className) : null;
  const rawText = code ? codeText(code.children) : null;

  if (lang === "mermaid" && rawText !== null) {
    return <MermaidBlock source={rawText} />;
  }
  if (lang === "svg" && rawText !== null) {
    return <SvgBlock source={rawText} />;
  }
  if (lang === "object" && rawText !== null) {
    return <ObjectBlock source={rawText} />;
  }
  if ((lang === "html" || lang === "htm") && rawText !== null) {
    return <HtmlBlock source={rawText} />;
  }

  function extractText(node: ReactNode): string {
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map(extractText).join("");
    if (node && typeof node === "object" && "props" in node) {
      return extractText((node as { props?: { children?: ReactNode } }).props?.children);
    }
    return "";
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(extractText(children));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="group/pre relative my-3 max-w-full min-w-0">
      <pre>{children}</pre>
      <button
        type="button"
        aria-label={copied ? "Copied" : "Copy code"}
        onClick={() => void copy()}
        className="absolute right-2.5 top-2.5 grid size-9 place-items-center rounded-xl border border-line bg-panel text-muted shadow-lift transition-[opacity,color,border-color,transform] hover:border-line-strong hover:text-ink active:scale-95"
      >
        {copied ? <Check aria-hidden="true" className="size-4 text-green" /> : <Copy aria-hidden="true" className="size-4" />}
      </button>
    </div>
  );
}

/**
 * Mobile-adaptive table:
 * - On desktop/tablet (`>= 640px`), renders a standard horizontal table with Copy (TSV + HTML).
 * - On mobile (`< 640px`), 2-column tables wrap cells cleanly to fit the screen without horizontal
 *   scroll, and 3+ column tables automatically stack each row into labeled cards using `data-label`.
 */
function ResponsiveTable({ children }: { children?: ReactNode }) {
  const tableRef = useRef<HTMLTableElement>(null);
  const [copied, setCopied] = useState(false);

  useLayoutEffect(() => {
    const table = tableRef.current;
    if (!table) return;
    const headers = Array.from(table.querySelectorAll("thead tr th")).map((th) => th.textContent?.trim() ?? "");
    const colCount =
      headers.length ||
      Math.max(0, ...Array.from(table.querySelectorAll("tbody tr")).map((tr) => tr.querySelectorAll("td").length));
    table.dataset.cols = String(colCount);
    if (colCount >= 3) {
      table.dataset.responsive = "stack";
    } else {
      delete table.dataset.responsive;
    }
    for (const row of Array.from(table.querySelectorAll("tbody tr"))) {
      Array.from(row.querySelectorAll("td")).forEach((cell, index) => {
        const label = headers[index];
        if (label) {
          cell.dataset.label = label;
        } else {
          delete cell.dataset.label;
        }
      });
    }
  }, [children]);

  async function copy() {
    const table = tableRef.current;
    if (!table) return;
    try {
      await writeClipboard(tableCopy(table));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="cg-table-wrap group/table relative my-3 max-w-full min-w-0">
      <div className="cg-table-scroll">
        <table ref={tableRef}>{children}</table>
      </div>
      <button
        type="button"
        aria-label={copied ? "Copied table" : "Copy table"}
        onClick={() => void copy()}
        className="cg-table-copy absolute right-2 top-2 grid size-8 place-items-center rounded-lg border border-line bg-panel text-muted shadow-lift transition-colors hover:border-line-strong hover:text-ink active:scale-95"
      >
        {copied ? <Check aria-hidden="true" className="size-3.5 text-green" /> : <Copy aria-hidden="true" className="size-3.5" />}
      </button>
    </div>
  );
}

/** The assistant's words. Renders Mermaid, SVG, HTML, responsive mobile tables and shared file objects safely. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="prose-chat">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          a: ({ href, children }) => {
            const clean = safeHref(href);
            if (!clean) {
              return <span>{children}</span>;
            }
            return (
              <a href={clean} target="_blank" rel="noreferrer noopener">
                {children}
              </a>
            );
          },
          pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
          table: ({ children }) => <ResponsiveTable>{children}</ResponsiveTable>,
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});

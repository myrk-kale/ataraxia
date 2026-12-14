import { Check, Copy } from "lucide-react";
import { memo, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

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
    <div className="group/pre relative my-2.5">
      <pre>{children}</pre>
      <button
        type="button"
        aria-label={copied ? "Copied" : "Copy code"}
        onClick={() => void copy()}
        className="absolute right-2 top-2 grid size-7 place-items-center rounded-sm border border-line bg-panel text-muted opacity-80 transition-opacity hover:border-line-strong hover:text-ink group-hover/pre:opacity-100"
      >
        {copied ? <Check aria-hidden="true" className="size-3.5 text-green" /> : <Copy aria-hidden="true" className="size-3.5" />}
      </button>
    </div>
  );
}

/** The assistant's words. Raw HTML is skipped, unsafe URL schemes are stripped, and code blocks copy cleanly. */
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
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});

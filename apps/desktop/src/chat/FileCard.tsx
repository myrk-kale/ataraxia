import { FileCode, FileSpreadsheet, FileText, Presentation } from "lucide-react";

type Kind = "sheet" | "slides" | "code" | "text";

const SHEETS = new Set(["xlsx", "xlsm", "xls", "ods", "csv", "tsv"]);
const SLIDES = new Set(["pptx", "odp"]);
const CODE = new Set(["html", "htm", "json", "xml"]);

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : "";
}

function kindOf(extension: string, mime: string): Kind {
  if (SHEETS.has(extension) || mime.includes("spreadsheet") || mime.includes("excel") || mime === "text/csv") {
    return "sheet";
  }
  if (SLIDES.has(extension) || mime.includes("presentation")) {
    return "slides";
  }
  if (CODE.has(extension) || mime === "application/json" || mime === "application/xml" || mime === "text/html") {
    return "code";
  }
  return "text";
}

const ICONS = { sheet: FileSpreadsheet, slides: Presentation, code: FileCode, text: FileText } as const;

/**
 * A document attached to a message: an icon for what it is, its name and its extension. The same
 * card is shown while the file waits to be sent and in the message afterwards, as a picture's
 * thumbnail is.
 */
export function FileCard({ name, mime }: { name: string; mime: string }) {
  const extension = extensionOf(name);
  const Icon = ICONS[kindOf(extension, mime)];
  return (
    <span className="flex min-h-14 max-w-52 items-center gap-2.5 rounded-cg-md border border-cg-line-strong bg-cg-panel px-3 py-2 text-small text-cg-ink">
      <Icon aria-hidden="true" className="flex-none text-cg-muted-strong" size={20} />
      <span className="min-w-0">
        <span className="block break-all">{name}</span>
        {extension ? <span className="block text-[11px] font-medium uppercase text-cg-muted">{extension}</span> : null}
      </span>
    </span>
  );
}

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AttachmentStrip } from "./AttachmentStrip";
import { FileCard } from "./FileCard";
import { MessageImages } from "./MessageImages";

const pdf = { id: "1", name: "report.pdf", mime: "application/pdf" };

describe("the card of a document", () => {
  it("shows an icon, the name and the extension", () => {
    const html = renderToStaticMarkup(<FileCard mime={pdf.mime} name={pdf.name} />);
    expect(html).toContain("report.pdf");
    expect(html).toContain(">pdf<");
    expect(html).toContain("<svg");
  });

  it("is the same card in the message as it was waiting to be sent", () => {
    const sent = renderToStaticMarkup(<MessageImages images={[pdf]} sessionId="s" />);
    const file = new File(["x"], "report.pdf", { type: "application/pdf" });
    const waiting = renderToStaticMarkup(<AttachmentStrip attachments={[{ id: "a", file, preview: "blob:x" }]} onRemove={() => {}} />);
    const card = renderToStaticMarkup(<FileCard mime={pdf.mime} name={pdf.name} />);
    expect(sent).toContain(card);
    expect(waiting).toContain(card);
  });

  it("tells a sheet, a presentation and a page apart by its icon", () => {
    const icon = (name: string, mime: string) => /lucide-([a-z-]+)/.exec(renderToStaticMarkup(<FileCard mime={mime} name={name} />))?.[1];
    const sheet = icon("data.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    const slides = icon("deck.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation");
    const page = icon("page.html", "text/html");
    const text = icon("notes.txt", "text/plain");
    expect(new Set([sheet, slides, page, text]).size).toBe(4);
  });

  it("does not invent an extension for a name without one", () => {
    expect(renderToStaticMarkup(<FileCard mime="text/plain" name="README" />)).not.toContain("uppercase");
  });
});

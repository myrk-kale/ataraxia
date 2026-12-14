/** Puts text on the clipboard. Resolves false when the browser refuses. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** The address of a session in this app, for pasting into another device's browser. */
export function sessionLink(id: string): string {
  return `${location.origin}/#/chat/${id}`;
}

export function fileName(title: string, extension: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .toLowerCase()
    .slice(0, 60);
  return `${slug || "conversation"}.${extension}`;
}

/**
 * Exports a file. A phone opens the system's share sheet with the file; a computer (or a phone whose
 * browser cannot share files) downloads it. Resolves to what happened so the screen can say so.
 */
export async function exportFile(name: string, text: string, mime = "text/markdown"): Promise<"shared" | "downloaded" | "cancelled"> {
  const file = new File([text], name, { type: mime });
  const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  if (touch && typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: name });
      return "shared";
    } catch (reason) {
      if (reason instanceof DOMException && reason.name === "AbortError") {
        return "cancelled";
      }
      // The share sheet failed for another reason: fall back to a download.
    }
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return "downloaded";
}

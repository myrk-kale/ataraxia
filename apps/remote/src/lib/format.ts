import type { RemoteProvider, RemoteStatus } from "@ataraxia/remote-core";

export const PROVIDER_LABELS: Record<RemoteProvider, string> = {
  fake: "Demo",
  opencode: "OpenCode",
  claude: "Claude Code",
  codex: "Codex",
  cursor: "Grok Build",
  antigravity: "Antigravity",
};

export function ago(iso: string, now = Date.now()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) {
    return "";
  }
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 60) {
    return "now";
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return `${minutes} min`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return `${hours} h`;
  }
  const days = Math.round(hours / 24);
  return days < 30 ? `${days} d` : new Date(then).toLocaleDateString();
}

export function statusLabel(status: RemoteStatus): string {
  switch (status) {
    case "working":
      return "Working";
    case "waiting-permission":
      return "Needs you";
    case "starting":
      return "Starting";
    case "stopping":
      return "Stopping";
    case "failed":
      return "Failed";
    case "stopped":
      return "Stopped";
    default:
      return "Ready";
  }
}

export const isBusy = (status: RemoteStatus) =>
  status === "working" || status === "starting" || status === "waiting-permission" || status === "stopping";

/** A name for this phone, from what the browser says it is. */
export function guessDeviceName(): string {
  const agent = navigator.userAgent;
  if (/iPhone/.test(agent)) {
    return "iPhone";
  }
  if (/iPad/.test(agent)) {
    return "iPad";
  }
  const android = /Android[^;]*; ([^;)]+)/.exec(agent)?.[1]?.replace(/ Build.*/, "").trim();
  if (android && android !== "K") {
    return android;
  }
  if (/Android/.test(agent)) {
    return "Android phone";
  }
  return "This browser";
}

/** The one line of a tool's input that says what it does. */
export function summarizeTool(name: string, input: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    return input.replace(/\s+/g, " ").trim().slice(0, 120);
  }
  if (parsed && typeof parsed === "object") {
    const record = parsed as Record<string, unknown>;
    for (const key of ["command", "file_path", "path", "pattern", "query", "url", "description", "prompt"]) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) {
        return value.replace(/\s+/g, " ").trim().slice(0, 120);
      }
    }
  }
  return name;
}

/** A photo, made small enough to send: at most 1600 px on a side, JPEG. Returns base64 with no prefix. */
export async function prepareImage(file: File): Promise<{ name: string; mime: string; data: string }> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
  if (!blob) {
    throw new Error("That picture could not be read.");
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  const base = file.name.replace(/\.[^.]+$/, "") || "photo";
  return { name: `${base}.jpg`, mime: "image/jpeg", data: btoa(binary) };
}

import { revealItemInDir } from "@tauri-apps/plugin-opener";

/** The menu line for showing something in the system's file manager, named as that system names it. */
export function revealLabel(userAgent: string = typeof navigator === "undefined" ? "" : navigator.userAgent): string {
  if (/Mac/i.test(userAgent)) {
    return "Reveal in Finder";
  }
  if (/Windows/i.test(userAgent)) {
    return "Show in File Explorer";
  }
  return "Show in File Manager";
}

/** `relative` below `root`, with the separator `root` already uses (Windows paths have backslashes). */
export function absolutePath(root: string, relative: string): string {
  const parts = relative.split("/").filter((part) => part !== "");
  if (parts.length === 0) {
    return root;
  }
  const separator = root.includes("\\") && !root.includes("/") ? "\\" : "/";
  return [root.replace(/[\\/]+$/, ""), ...parts].join(separator);
}

/** The folder of the repository open in this window; the app shell keeps it current. */
let projectRoot: string | null = null;

export function setProjectRoot(path: string | null): void {
  projectRoot = path;
}

export function hasProjectRoot(): boolean {
  return projectRoot !== null;
}

/** Shows the open repository's folder in the file manager. */
export async function revealProject(): Promise<void> {
  if (projectRoot === null) {
    throw new Error("Open a repository first.");
  }
  await revealItemInDir(projectRoot);
}

/** Shows a file or folder of the open repository (a path relative to it) in the file manager. */
export async function revealInProject(relative: string): Promise<void> {
  if (projectRoot === null) {
    throw new Error("Open a repository first.");
  }
  await revealItemInDir(absolutePath(projectRoot, relative));
}

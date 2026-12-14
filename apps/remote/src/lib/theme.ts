export type ThemeChoice = "system" | "light" | "dark";

const KEY = "ataraxia-remote-theme";

export function readTheme(): ThemeChoice {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === "light" || raw === "dark" || raw === "system") {
      return raw;
    }
  } catch {
    // Storage unavailable.
  }
  return "system";
}

export function applyTheme(choice: ThemeChoice): void {
  const root = document.documentElement;
  root.classList.remove("light", "dark");
  if (choice === "light" || choice === "dark") {
    root.classList.add(choice);
  }
  try {
    localStorage.setItem(KEY, choice);
  } catch {
    // Ignore storage quota / private mode errors.
  }
}

export type ThemeChoice = "system" | "light" | "dark";
export type AccentName = "violet" | "blue" | "teal" | "green" | "orange" | "rose";

/** The accent in each theme: the colour of text and marks, and the quiet wash behind them. Contrast is checked in test/appearance.test.ts. */
export const ACCENTS: Record<AccentName, { label: string; light: { fg: string; bg: string }; dark: { fg: string; bg: string } }> = {
  violet: { label: "Violet", light: { fg: "#665698", bg: "#f0edf8" }, dark: { fg: "#a99cd8", bg: "#2a2740" } },
  blue: { label: "Blue", light: { fg: "#2f5fb3", bg: "#e9f0fb" }, dark: { fg: "#8fb4f0", bg: "#1d2a42" } },
  teal: { label: "Teal", light: { fg: "#1f6b66", bg: "#e4f3f1" }, dark: { fg: "#6fc4bd", bg: "#17302e" } },
  green: { label: "Green", light: { fg: "#2c6b55", bg: "#e6f3ed" }, dark: { fg: "#7cc5a1", bg: "#17302a" } },
  orange: { label: "Orange", light: { fg: "#a8500f", bg: "#fbeee3" }, dark: { fg: "#f0a566", bg: "#3a2616" } },
  rose: { label: "Rose", light: { fg: "#a8325a", bg: "#fbe9ef" }, dark: { fg: "#ee94b2", bg: "#3a1c28" } },
};

/** The colour of the system bars: the canvas the phone's screens sit on, in each theme. */
export const CHROME = { light: "#fafaf9", dark: "#111211" } as const;

const THEME_KEY = "ataraxia-remote-theme";
const ACCENT_KEY = "ataraxia-remote-accent";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage unavailable or full: the choice lasts until the page closes.
  }
}

export function readTheme(): ThemeChoice {
  const raw = read(THEME_KEY);
  return raw === "light" || raw === "dark" || raw === "system" ? raw : "system";
}

export function readAccent(): AccentName {
  const raw = read(ACCENT_KEY);
  return raw !== null && raw in ACCENTS ? (raw as AccentName) : "violet";
}

function effective(choice: ThemeChoice): "light" | "dark" {
  if (choice !== "system") {
    return choice;
  }
  return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/** Puts the chosen theme and accent on the page, and the system bars in the colour of the canvas. */
export function applyAppearance(theme: ThemeChoice = readTheme(), accent: AccentName = readAccent()): void {
  const root = document.documentElement;
  root.classList.remove("light", "dark");
  if (theme !== "system") {
    root.classList.add(theme);
  }
  const mode = effective(theme);
  root.style.backgroundColor = CHROME[mode];
  root.style.colorScheme = mode;
  if (accent === "violet") {
    root.style.removeProperty("--cg-accent");
    root.style.removeProperty("--cg-accent-bg");
  } else {
    root.style.setProperty("--cg-accent", ACCENTS[accent][mode].fg);
    root.style.setProperty("--cg-accent-bg", ACCENTS[accent][mode].bg);
  }
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    meta.remove();
  }
  const bar = document.createElement("meta");
  bar.name = "theme-color";
  bar.content = CHROME[mode];
  document.head.append(bar);
  let scheme = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (!scheme) {
    scheme = document.createElement("meta");
    scheme.name = "color-scheme";
    document.head.append(scheme);
  }
  scheme.content = mode;
}

export function applyTheme(choice: ThemeChoice): void {
  write(THEME_KEY, choice);
  applyAppearance(choice, readAccent());
}

export function applyAccent(accent: AccentName): void {
  write(ACCENT_KEY, accent);
  applyAppearance(readTheme(), accent);
}

/** Follows the system theme while the choice is "system". Returns the stop function. */
export function followSystemTheme(): () => void {
  if (typeof matchMedia !== "function") {
    return () => undefined;
  }
  const query = matchMedia("(prefers-color-scheme: dark)");
  const change = () => readTheme() === "system" && applyAppearance();
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
}

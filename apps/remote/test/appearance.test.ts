import { expect, it } from "vitest";
import { contrast } from "../src/lib/color";
import { ACCENTS, CHROME } from "../src/lib/theme";

// The tokens of styles.css, in both themes: the ratios are computed, not judged by eye.
const TOKENS = {
  light: { canvas: "#fafaf9", panel: "#ffffff", tint: "#f4f4f1", ink: "#232522", muted: "#686b66", mutedStrong: "#50534e", red: "#a4444c", amber: "#8a5a12", green: "#2c6b55", primary: "#252724", onPrimary: "#ffffff", control: "#898b86", addBg: "#ebf5ef", addFg: "#276549", delBg: "#f9eeee", delFg: "#8a3d44" },
  dark: { canvas: "#111211", panel: "#161715", tint: "#1f211e", ink: "#e8e9e6", muted: "#8b8e89", mutedStrong: "#a9aca6", red: "#d98a90", amber: "#e4ad67", green: "#6eae8e", primary: "#e8e9e6", onPrimary: "#151614", control: "#6f726c", addBg: "#1c2b24", addFg: "#86c3a4", delBg: "#2d2021", delFg: "#e2a0a5" },
} as const;

for (const mode of ["light", "dark"] as const) {
  const t = TOKENS[mode];
  it(`reading text passes AA (4.5:1) in the ${mode} theme`, () => {
    const pairs: [string, string, string][] = [
      ["ink on panel", t.ink, t.panel],
      ["ink on canvas", t.ink, t.canvas],
      ["muted on panel", t.muted, t.panel],
      ["muted on canvas", t.muted, t.canvas],
      ["muted on tint", t.muted, t.tint],
      ["muted-strong on tint", t.mutedStrong, t.tint],
      ["red on panel", t.red, t.panel],
      ["red on canvas", t.red, t.canvas],
      ["amber on canvas", t.amber, t.canvas],
      ["green on panel", t.green, t.panel],
      ["on-primary on primary", t.onPrimary, t.primary],
      ["added text", t.addFg, t.addBg],
      ["removed text", t.delFg, t.delBg],
    ];
    const failing = pairs.filter(([, fg, bg]) => contrast(fg, bg) < 4.5).map(([name, fg, bg]) => `${name} ${contrast(fg, bg).toFixed(2)}`);
    expect(failing).toEqual([]);
  });

  it(`controls and icons pass 3:1 in the ${mode} theme`, () => {
    expect(contrast(t.control, t.panel)).toBeGreaterThanOrEqual(3);
  });

  it(`every accent passes AA as text and on its own wash in the ${mode} theme`, () => {
    const failing: string[] = [];
    for (const [name, accent] of Object.entries(ACCENTS)) {
      const { fg, bg } = accent[mode];
      for (const [where, ground] of [["panel", t.panel], ["canvas", t.canvas], ["tint", t.tint], ["its wash", bg]] as const) {
        const ratio = contrast(fg, ground);
        if (ratio < 4.5) failing.push(`${name} on ${where}: ${ratio.toFixed(2)}`);
      }
    }
    expect(failing).toEqual([]);
  });
}

it("the system bars take the colour of the canvas the screens sit on", () => {
  expect(CHROME).toEqual({ light: TOKENS.light.canvas, dark: TOKENS.dark.canvas });
});

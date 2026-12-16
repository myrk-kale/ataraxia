import { RAMP } from "../chat/asciiArt";

/** How strongly the tide moves: nearly still while it waits, full while an update runs, calm once it ends. */
export const TIDE_ENERGY = { waiting: 0.5, running: 1, settled: 0.1 } as const;

/**
 * A few rows of ASCII waves, in the same characters the empty chat is drawn with. The water is
 * thin at the top and deeper at the bottom; `energy` (0 to 1) is how tall and how bright the waves
 * get, and `time` (seconds) is where they are. Pure: the same inputs draw the same rows.
 */
export function tideRows(cols: number, rows: number, time: number, energy: number): string[] {
  const out: string[] = [];
  for (let y = 0; y < rows; y += 1) {
    const depth = rows === 1 ? 1 : 0.3 + 0.7 * (y / (rows - 1));
    let row = "";
    for (let x = 0; x < cols; x += 1) {
      const wave = Math.sin(x * 0.42 - time * 1.7 + y * 1.1) * 0.5 + 0.5;
      const swell = Math.sin(x * 0.11 + time * 0.5) * 0.5 + 0.5;
      const value = (wave * 0.62 + swell * 0.38) * depth * energy;
      row += RAMP[Math.min(RAMP.length - 1, Math.max(0, Math.floor(value * RAMP.length)))];
    }
    out.push(row);
  }
  return out;
}

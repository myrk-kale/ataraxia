import { describe, expect, it } from "vitest";
import { RAMP } from "../chat/asciiArt";
import { tideRows, TIDE_ENERGY } from "./tide";

const ink = (rows: string[]) => [...rows.join("")].reduce((sum, ch) => sum + RAMP.indexOf(ch), 0);

describe("the tide drawn behind the agent updates", () => {
  it("has the size asked for and only the characters of the app's ASCII ramp", () => {
    const rows = tideRows(30, 4, 1.5, 0.8);
    expect(rows).toHaveLength(4);
    expect(rows.every((row) => row.length === 30)).toBe(true);
    expect([...rows.join("")].every((ch) => RAMP.includes(ch))).toBe(true);
  });

  it("is blank with no energy and gets inkier as the energy grows", () => {
    expect(tideRows(20, 3, 2, 0).join("").trim()).toBe("");
    const ink_ = (energy: number) => ink(tideRows(40, 4, 3, energy));
    expect(ink_(TIDE_ENERGY.settled)).toBeLessThan(ink_(TIDE_ENERGY.waiting));
    expect(ink_(TIDE_ENERGY.waiting)).toBeLessThan(ink_(TIDE_ENERGY.running));
  });

  it("moves with time, is deeper at the bottom, and is the same for the same inputs", () => {
    expect(tideRows(24, 3, 1, 1)).not.toEqual(tideRows(24, 3, 2.3, 1));
    expect(tideRows(24, 3, 1, 1)).toEqual(tideRows(24, 3, 1, 1));
    const rows = tideRows(60, 4, 0.7, 1);
    expect(ink([rows[3]])).toBeGreaterThan(ink([rows[0]]));
  });
});

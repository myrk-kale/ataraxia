import { describe, expect, it } from "vitest";
import { glassWave, knockDepth } from "./knock";

describe("knocking on the glass", () => {
  it("draws back and reaches the glass twice before settling", () => {
    expect(knockDepth(.3)).toBeLessThan(0);
    expect(knockDepth(.66)).toBe(1);
    expect(knockDepth(1.03)).toBeLessThan(0);
    expect(knockDepth(1.30)).toBeCloseTo(.94);
    expect(knockDepth(Infinity)).toBe(0);
  });

  it("starts each ripple on contact and clears it after recoil", () => {
    expect(glassWave(.65).opacity).toBe(0);
    for (const hit of [.66, 1.30]) {
      expect(glassWave(hit).opacity).toBe(1);
      expect(glassWave(hit + .25).radius).toBeGreaterThan(glassWave(hit).radius);
      expect(glassWave(hit + .56).opacity).toBe(0);
    }
  });
});

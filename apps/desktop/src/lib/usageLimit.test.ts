import { describe, expect, it } from "vitest";
import type { ProviderUsage } from "./usage";
import { createLimitGuard, DEFAULT_USAGE_LIMIT, normalizeUsageLimit } from "./usageLimit";

const NOW = 1_000_000;

function usage(five: number, week = 10, overrides: Partial<ProviderUsage> = {}): ProviderUsage {
  return {
    provider: "claude",
    profile: null,
    plan: null,
    updatedAt: NOW,
    windows: [
      { kind: "five_hour", usedPercent: five, resetsAt: NOW + 3600 },
      { kind: "weekly", usedPercent: week, resetsAt: NOW + 86400 },
    ],
    ...overrides,
  };
}

describe("normalizeUsageLimit", () => {
  it("defaults to on at 95", () => {
    expect(normalizeUsageLimit(null)).toEqual(DEFAULT_USAGE_LIMIT);
    expect(DEFAULT_USAGE_LIMIT).toEqual({ enabled: true, threshold: 95 });
  });

  it("keeps the level in range and drops what is not a setting", () => {
    expect(normalizeUsageLimit({ threshold: 10 }).threshold).toBe(50);
    expect(normalizeUsageLimit({ threshold: 400 }).threshold).toBe(100);
    expect(normalizeUsageLimit({ threshold: 80.4 }).threshold).toBe(80);
    expect(normalizeUsageLimit({ threshold: "high", enabled: "no" })).toEqual(DEFAULT_USAGE_LIMIT);
    expect(normalizeUsageLimit({ enabled: false }).enabled).toBe(false);
  });
});

describe("createLimitGuard", () => {
  it("reports simultaneous windows together without repeating either one", () => {
    const guard = createLimitGuard();
    guard.prime(usage(94, 94), NOW, 95);
    expect(guard.observe(usage(95, 95), NOW, 95).map((item) => item.kind)).toEqual(["five_hour", "weekly"]);
    expect(guard.observe(usage(96, 96), NOW, 95)).toEqual([]);
  });

  it("reports a limit once when it gets to the threshold", () => {
    const guard = createLimitGuard();
    expect(guard.observe(usage(90), NOW, 95)).toEqual([]);
    const crossings = guard.observe(usage(96), NOW, 95);
    expect(crossings).toEqual([
      { provider: "claude", profile: null, kind: "five_hour", name: "5-hour limit", percent: 96, resetsAt: NOW + 3600 },
    ]);
    expect(guard.observe(usage(97), NOW, 95)).toEqual([]);
    expect(guard.observe(usage(100), NOW, 95)).toEqual([]);
  });

  it("acts again only after the limit went under the threshold", () => {
    const guard = createLimitGuard();
    guard.observe(usage(96), NOW, 95);
    expect(guard.observe(usage(20), NOW, 95)).toEqual([]);
    expect(guard.observe(usage(95), NOW, 95)).toHaveLength(1);
  });

  it("counts a window that started over since the report as under", () => {
    const guard = createLimitGuard();
    guard.observe(usage(96), NOW, 95);
    expect(guard.observe(usage(96), NOW + 3601, 95)).toEqual([]);
    expect(guard.observe(usage(96), NOW, 95)).toHaveLength(1);
  });

  it("watches either limit, and each provider and profile on its own", () => {
    const guard = createLimitGuard();
    expect(guard.observe(usage(10, 99), NOW, 95).map((item) => item.kind)).toEqual(["weekly"]);
    expect(guard.observe(usage(10, 99, { profile: "work" }), NOW, 95)).toHaveLength(1);
    expect(guard.observe(usage(99, 99, { provider: "codex" }), NOW, 95)).toHaveLength(2);
  });

  it("does not take a limit that was already over when the app opened for a crossing", () => {
    const guard = createLimitGuard();
    guard.prime(usage(98), NOW, 95);
    expect(guard.observe(usage(98), NOW, 95)).toEqual([]);
    guard.observe(usage(5), NOW, 95);
    expect(guard.observe(usage(96), NOW, 95)).toHaveLength(1);
  });
});

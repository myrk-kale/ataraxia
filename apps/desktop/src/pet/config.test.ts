import { describe, expect, it } from "vitest";
import { COLORS, DEFAULT_PET, loadPet, loadPlace, NAME_MAX, sanitize, SCALE, savePet, savePlace, sizeOf, STORAGE_KEY } from "./config";

function memory(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value), removeItem: (key: string) => void data.delete(key) };
}

describe("the companion's config", () => {
  it("starts off, and falls back to the default for anything unreadable", () => {
    expect(sanitize(null)).toEqual(DEFAULT_PET);
    expect(sanitize("nope")).toEqual(DEFAULT_PET);
    expect(sanitize({ color: "red", scale: "big", name: 3 })).toEqual(DEFAULT_PET);
    expect(loadPet(memory({ [STORAGE_KEY]: "{broken" }))).toEqual(DEFAULT_PET);
  });

  it("reads the mode of older versions: mini is the companion", () => {
    expect(sanitize({ mode: "mini" }).mode).toBe("pet");
    expect(sanitize({ mode: "pet" }).mode).toBe("pet");
    expect(sanitize({ mode: "whatever" }).mode).toBe("off");
  });

  it("keeps the colour, name and size inside what is allowed", () => {
    const got = sanitize({ color: "#ABCDEF", name: `  ${"x".repeat(80)}  `, scale: 9 });
    expect(got.color).toBe("#abcdef");
    expect(got.name).toHaveLength(NAME_MAX);
    expect(got.scale).toBe(SCALE.max);
    expect(sanitize({ scale: 0.1 }).scale).toBe(SCALE.min);
    expect(COLORS).toContain(DEFAULT_PET.color);
  });

  it("saves and loads, and sizes by scale", () => {
    const store = memory();
    savePet({ ...DEFAULT_PET, mode: "pet", scale: 1.5 }, store);
    expect(loadPet(store)).toMatchObject({ mode: "pet", scale: 1.5 });
    expect(sizeOf({ scale: 2 })).toBe(2 * sizeOf({ scale: 1 }));
  });

  it("keeps where it stands apart from its looks, and forgets it on request", () => {
    const store = memory();
    expect(loadPlace(store)).toBeNull();
    savePlace({ x: 10, y: 20 }, store);
    expect(loadPlace(store)).toEqual({ x: 10, y: 20 });
    expect(store.getItem(STORAGE_KEY)).toBeNull();
    savePlace(null, store);
    expect(loadPlace(store)).toBeNull();
  });
});

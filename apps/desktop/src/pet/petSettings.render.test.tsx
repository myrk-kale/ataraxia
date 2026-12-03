// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { STORAGE_KEY } from "./config";
import { PetSettings } from "./PetSettings";
import { forgetPetForTests } from "./store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const stored = () => JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "null");
const byLabel = (label: string) => host.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
const byText = (text: string) => [...host.querySelectorAll<HTMLElement>("button")].find((node) => node.textContent?.trim() === text)!;

beforeEach(() => {
  window.localStorage.clear();
  forgetPetForTests();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<PetSettings />));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("the companion's settings", () => {
  it("is off until it is turned on, and turning it on is remembered", () => {
    expect(byLabel("Show the companion").querySelector("[aria-checked='true']")?.textContent).toBe("Off");
    act(() => byText("On").click());
    expect(stored().mode).toBe("pet");
  });

  it("remembers the finish and resets it while hidden", () => {
    act(() => byText("Satin").click());
    expect(stored().finish).toBe("satin");
    expect(byText("Satin").getAttribute("aria-pressed")).toBe("true");
    act(() => byText("Reset").click());
    expect(stored()).toMatchObject({ mode: "off", finish: "glass" });
  });

  it("dives on the second of two quick pokes", () => {
    const pet = host.querySelector<HTMLElement>(".manta")!;
    act(() => byLabel("Pet Ata").click());
    expect(pet.dataset.diving).toBeUndefined();
    act(() => byLabel("Pet Ata").click());
    expect(pet.dataset.diving).toBe("true");

  });

  it("changes the colour", () => {
    act(() => byLabel("Colour #e2a03f").click());
    expect(stored().color).toBe("#e2a03f");
    expect(byLabel("Colour #e2a03f").getAttribute("aria-pressed")).toBe("true");
  });

  it("offers the moods to preview, one pressed at a time", () => {
    const group = byLabel("Preview a mood");
    expect([...group.querySelectorAll("button")].map((node) => node.textContent)).toEqual(["Resting", "Needs you", "Agents working", "Happy", "In love", "Sleepy"]);
    act(() => byText("Happy").click());
    expect(byText("Happy").getAttribute("aria-pressed")).toBe("true");
    expect(byText("Resting").getAttribute("aria-pressed")).toBe("false");
  });

  it("starts over without turning it off", () => {
    act(() => byText("On").click());
    act(() => byLabel("Colour #e0695f").click());
    act(() => byText("Reset").click());
    expect(stored()).toMatchObject({ mode: "pet", color: "#191a1e" });
  });
});

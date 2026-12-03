import { describe, expect, it } from "vitest";
import { BUBBLE_HEIGHT, bubbleSide, layoutFor, lookAt, placeFrom, startPlace, visiblePlace, windowAt, type Rect } from "./layout";

const screen: Rect = { x: 0, y: 0, width: 1440, height: 900 };
const second: Rect = { x: 1440, y: 0, width: 1920, height: 1080 };

describe("the companion's window", () => {
  it("is as big as what is shown: the body alone, or the body with its bubble", () => {
    const alone = layoutFor(120, null);
    const told = layoutFor(120, "above");
    expect(alone.width).toBeLessThan(told.width);
    expect(told.height - alone.height).toBeGreaterThanOrEqual(BUBBLE_HEIGHT);
  });

  it("keeps the body where it was when the bubble comes and goes", () => {
    const place = { x: 500, y: 400 };
    for (const side of [null, "above", "below"] as const) {
      const layout = layoutFor(120, side);
      expect(placeFrom(windowAt(place, layout), layout)).toEqual(place);
    }
  });

  it("puts the bubble below when there is no room above", () => {
    expect(bubbleSide({ x: 500, y: 400 }, [screen])).toBe("above");
    expect(bubbleSide({ x: 500, y: 20 }, [screen])).toBe("below");
  });

  it("starts low on the right, and comes back there when its monitor is gone", () => {
    const start = startPlace(120, [screen]);
    expect(start.x).toBeGreaterThan(screen.width / 2);
    expect(start.y).toBeGreaterThan(screen.height / 2);
    expect(visiblePlace({ x: 2000, y: 300 }, 120, [screen, second])).toEqual({ x: 2000, y: 300 });
    expect(visiblePlace({ x: 2000, y: 300 }, 120, [screen])).toEqual(start);
    expect(visiblePlace(null, 120, [screen])).toEqual(start);
  });

  it("looks toward the pointer, up being positive", () => {
    expect(lookAt({ x: 800, y: 0 }).x).toBe(1);
    expect(lookAt({ x: 0, y: -100 }).y).toBeGreaterThan(0);
    expect(lookAt({ x: 0, y: 0 }).x).toBe(0);
  });
});

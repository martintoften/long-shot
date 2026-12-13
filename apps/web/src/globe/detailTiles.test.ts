import { describe, expect, it } from "vitest";
import { MAX_LEVEL, chooseLevel } from "./detailTiles.ts";

// Ground degrees per CSS px at the screen center for globe.gl's 50 degree camera.
const degPerPx = (altitude: number, heightPx: number) => (2 * Math.tan((25 * Math.PI) / 180) * (180 / Math.PI) * altitude) / heightPx;
const OSLO = (59.91 * Math.PI) / 180;

describe("chooseLevel", () => {
  it("asks for no tiles while the base texture is as sharp as the screen", () => {
    expect(chooseLevel(degPerPx(2.5, 900), OSLO, 8192)).toBeNull();
    expect(chooseLevel(degPerPx(0.5, 900), OSLO, 8192)).toBeNull();
  });

  it("starts tiles later on the 8K base than on the 4K one", () => {
    const view = degPerPx(0.5, 900);
    expect(chooseLevel(view, OSLO, 8192)).toBeNull();
    expect(chooseLevel(view, OSLO, 4096)).not.toBeNull();
  });

  it("uses the finest level at the closest zoom on desktop and phone", () => {
    expect(chooseLevel(degPerPx(0.06, 900), OSLO, 8192)).toBe(MAX_LEVEL);
    expect(chooseLevel(degPerPx(0.06, 844), OSLO, 4096)).toBe(MAX_LEVEL);
  });

  it("picks a level whose pixel spans at most 1.25 CSS px and more than half that", () => {
    for (const altitude of [0.08, 0.12, 0.2, 0.3]) {
      const view = degPerPx(altitude, 900);
      const z = chooseLevel(view, OSLO, 8192)!;
      if (z === MAX_LEVEL) continue;
      const pixelDeg = (360 * Math.cos(OSLO)) / (256 * 2 ** z);
      expect(pixelDeg / view).toBeLessThanOrEqual(1.25);
      expect(pixelDeg / view).toBeGreaterThan(0.625);
    }
  });
});

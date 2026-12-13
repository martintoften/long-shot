import { describe, expect, it, vi } from "vitest";
import { createRegionLookup, REGION_SNAP_KM, type RegionShapes, type RegionUnit } from "./region-lookup.ts";

// Country AA: region R1 is 10..20 E, 0..10 N with a hole (a lake) at 14..16 E, 4..6 N, region R2 is 20..30 E.
// R1 holds counties C1 (10..15 E) and C2 (15..20 E). R2 holds C4, which covers only its west (20..25 E), and C3, a
// small county at 22..23 E, 2..3 N that C4 overlaps, as neighbours do after simplification. R3 (30..40 E) has no counties.
const deg = (x: number) => Math.round(x * 1e4);
const ring = (pts: [number, number][]) =>
  pts.flatMap(([x, y], i) => (i === 0 ? [deg(x), deg(y)] : [deg(x - pts[i - 1]![0]), deg(y - pts[i - 1]![1])]));
const box = (x0: number, y0: number, x1: number, y1: number) => ring([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
const unit = (id: string, level: RegionUnit["level"], parent: number | null, polygons: number[][][]): RegionUnit => ({
  id,
  level,
  parent,
  name: `Name ${id}`,
  polygons,
});
const AA: RegionShapes = {
  scale: 1e4,
  country: "AA",
  units: [
    unit("R1", "region", null, [[box(10, 0, 20, 10), box(14, 4, 16, 6)]]),
    unit("R2", "region", null, [[box(20, 0, 30, 10)]]),
    unit("R3", "region", null, [[box(30, 0, 40, 10)]]),
    unit("C1", "county", 0, [[box(10, 0, 15, 10)]]),
    unit("C2", "county", 0, [[box(15, 0, 20, 10)]]),
    unit("C4", "county", 1, [[box(20, 0, 25, 10)]]),
    unit("C3", "county", 1, [[box(22, 2, 23, 3)]]),
  ],
};
// Country BB: region E straddles the antimeridian as two polygons, S touches it from the west only. No county tier.
const BB: RegionShapes = {
  scale: 1e4,
  country: "BB",
  units: [
    unit("E", "region", null, [[box(175, -20, 180, -15)], [box(-180, -20, -175, -15)]]),
    unit("W", "region", null, [[box(170, -20, 175, -15)]]),
    unit("S", "region", null, [[box(175, -30, 180, -25)]]),
  ],
};

function fake() {
  const load = vi.fn(async (cc: string) => ({ AA, BB })[cc] ?? null);
  const lookup = createRegionLookup(load, { AA: { region: 3, county: 4 }, BB: { region: 3, county: 0 } });
  return { load, lookup };
}

describe("createRegionLookup", () => {
  it("finds the region and county under a point", async () => {
    const { lookup } = fake();
    expect(await lookup.lookup({ lat: 1, lng: 11 }, "AA", "region")).toEqual({ id: "R1", name: "Name R1" });
    expect(await lookup.lookup({ lat: 1, lng: 11 }, "AA", "county")).toEqual({ id: "C1", name: "Name C1" });
    expect((await lookup.lookup({ lat: 1, lng: 17 }, "AA", "county"))?.id).toBe("C2");
  });

  it("lets the smaller overlapping unit win", async () => {
    const { lookup } = fake();
    expect((await lookup.lookup({ lat: 2.5, lng: 22.5 }, "AA", "county"))?.id).toBe("C3");
    expect((await lookup.lookup({ lat: 5, lng: 24 }, "AA", "county"))?.id).toBe("C4");
  });

  it("treats a hole as outside and snaps to the nearest edge within the snap distance", async () => {
    const { lookup } = fake();
    // The hole is 2° wide, so its middle is about 111 km from any edge, its edge zone within 30 km.
    expect(await lookup.lookup({ lat: 5, lng: 15 }, "AA", "region")).toBeNull();
    expect((await lookup.lookup({ lat: 4.1, lng: 15 }, "AA", "region"))?.id).toBe("R1");
    expect(REGION_SNAP_KM).toBeLessThan(111);
    expect(await lookup.lookup({ lat: 12, lng: 15 }, "AA", "region")).toBeNull();
    expect((await lookup.lookup({ lat: 10.1, lng: 12 }, "AA", "county"))?.id).toBe("C1");
  });

  it("returns a county of the region found at the same point", async () => {
    const { lookup } = fake();
    // Just east of the R1/R2 border: R2, so the county must be one of R2's even though C2's edge is as close.
    expect((await lookup.lookup({ lat: 5, lng: 20.01 }, "AA", "region"))?.id).toBe("R2");
    expect((await lookup.lookup({ lat: 5, lng: 20.01 }, "AA", "county"))?.id).toBe("C4");
  });

  it("gives the region as the county where the region has no county under the point", async () => {
    const { lookup } = fake();
    expect(await lookup.lookup({ lat: 5, lng: 35 }, "AA", "county")).toEqual({ id: "R3", name: "Name R3" });
    // R2's east is more than the snap distance from C4.
    expect((await lookup.lookup({ lat: 5, lng: 28 }, "AA", "county"))?.id).toBe("R2");
    expect(await lookup.lookup({ lat: 15, lng: 35 }, "AA", "county")).toBeNull();
  });

  it("handles a country split by the antimeridian, including a snap across it", async () => {
    const { lookup } = fake();
    expect((await lookup.lookup({ lat: -17, lng: 179.5 }, "BB", "region"))?.id).toBe("E");
    expect((await lookup.lookup({ lat: -17, lng: -179.5 }, "BB", "region"))?.id).toBe("E");
    expect((await lookup.lookup({ lat: -17, lng: 172 }, "BB", "region"))?.id).toBe("W");
    // 0.1° east of S, across the antimeridian, is about 10 km.
    expect((await lookup.lookup({ lat: -27, lng: -179.9 }, "BB", "region"))?.id).toBe("S");
    expect(await lookup.lookup({ lat: -27, lng: -179 }, "BB", "region")).toBeNull();
  });

  it("knows which countries have which tier and returns null without data", async () => {
    const { lookup, load } = fake();
    expect(lookup.hasLevel("AA", "county")).toBe(true);
    expect(lookup.hasLevel("BB", "region")).toBe(true);
    expect(lookup.hasLevel("BB", "county")).toBe(false);
    expect(lookup.hasLevel("CC", "region")).toBe(false);
    expect(await lookup.lookup({ lat: -17, lng: 179.5 }, "BB", "county")).toBeNull();
    expect(await lookup.lookup({ lat: 1, lng: 11 }, "CC", "region")).toBeNull();
    expect(load).not.toHaveBeenCalledWith("CC");
  });

  it("loads each country once, even for concurrent lookups, and retries a failed load", async () => {
    const { lookup, load } = fake();
    await Promise.all([1, 2, 3].map((lat) => lookup.lookup({ lat, lng: 11 }, "AA", "county")));
    expect(load).toHaveBeenCalledTimes(1);
    load.mockRejectedValueOnce(new Error("offline"));
    await expect(lookup.lookup({ lat: -17, lng: 179.5 }, "BB", "region")).rejects.toThrow("offline");
    expect((await lookup.lookup({ lat: -17, lng: 179.5 }, "BB", "region"))?.id).toBe("E");
    expect(load).toHaveBeenCalledTimes(3);
  });
});

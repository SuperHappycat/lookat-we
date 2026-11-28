import { describe, expect, it } from "vitest";
import { packLandmarksXY, type Landmark } from "../src/core";

describe("packLandmarksXY", () => {
  it("packs x/y pairs in order and drops z", () => {
    const lm: Landmark[] = [
      { x: 0.1, y: 0.2, z: 0.9 },
      { x: 0.3, y: 0.4, z: -0.1 },
      { x: 0.5, y: 0.6 },
    ];
    const packed = packLandmarksXY(lm);
    expect(packed).toBeInstanceOf(Float32Array);
    expect(packed.length).toBe(lm.length * 2);
    // Float32Array coarsens precision vs. the float64 literals below, so
    // compare per-element rather than with a deep-equal.
    [0.1, 0.2, 0.3, 0.4, 0.5, 0.6].forEach((expected, i) => expect(packed[i]).toBeCloseTo(expected));
  });

  it("handles a full 478-point face mesh", () => {
    const lm: Landmark[] = Array.from({ length: 478 }, (_, i) => ({ x: i / 478, y: 1 - i / 478 }));
    const packed = packLandmarksXY(lm);
    expect(packed.length).toBe(956);
    expect(packed[0]).toBeCloseTo(0);
    expect(packed[1]).toBeCloseTo(1);
    expect(packed[954]).toBeCloseTo(477 / 478);
    expect(packed[955]).toBeCloseTo(1 - 477 / 478);
  });

  it("returns an empty buffer for no landmarks", () => {
    expect(packLandmarksXY([]).length).toBe(0);
  });
});

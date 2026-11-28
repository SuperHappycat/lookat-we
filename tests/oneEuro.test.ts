import { describe, expect, it } from "vitest";
import { OneEuroFilter } from "../src/oneEuro";

describe("OneEuroFilter", () => {
  it("smooths high-frequency noise around a steady signal", () => {
    const filter = new OneEuroFilter();
    const dt = 1 / 60;
    let t = 0;
    let out = 0.5;
    // Deterministic "noise": a small, fast oscillation around 0.5.
    for (let i = 0; i < 60; i++) {
      t += dt;
      const noisy = 0.5 + Math.sin(i * 1.7) * 0.05;
      out = filter.filter(noisy, t);
    }
    expect(Math.abs(out - 0.5)).toBeLessThan(0.02);
  });

  it("tracks a step change without staying stuck at the old value", () => {
    const filter = new OneEuroFilter();
    const dt = 1 / 60;
    let t = 0;
    let out = filter.filter(0.2, t);
    for (let i = 0; i < 5; i++) {
      t += dt;
      out = filter.filter(0.2, t);
    }
    expect(out).toBeCloseTo(0.2, 1);

    // Step to 0.8 and let the filter settle.
    for (let i = 0; i < 60; i++) {
      t += dt;
      out = filter.filter(0.8, t);
    }
    expect(out).toBeGreaterThan(0.75);
  });

  it("seeds on the first sample and resets cleanly", () => {
    const filter = new OneEuroFilter();
    expect(filter.filter(0.42, 0)).toBe(0.42);
    filter.filter(0.9, 1 / 60);
    filter.reset();
    // After reset, the next sample seeds again rather than smoothing
    // toward the pre-reset state.
    expect(filter.filter(0.1, 0)).toBe(0.1);
  });
});

import { describe, expect, it } from "vitest";
import { fitCalibration, isCalibrationGood } from "../src/calibration";
import { predict } from "../src/core";
import type { CalibrationPoint, GazeFeatures } from "../src/types";

/**
 * Deterministic synthetic features: iris/look/yaw all vary linearly with
 * the known target position, plus a small reproducible "jitter" (no
 * Math.random, so the test is not flaky). This lets the test assert that
 * fitCalibration recovers a model whose predict() maps back to the
 * target positions it was fit on.
 */
function makeFeatures(target: number, n: number, jitter = 0.01): GazeFeatures[] {
  const out: GazeFeatures[] = [];
  for (let i = 0; i < n; i++) {
    const j = (((i * 37) % 11) / 10 - 0.5) * jitter; // small, bounded, deterministic
    out.push({
      iris: 0.3 + 0.4 * target + j,
      look: 0.1 * target + j,
      yaw: -0.05 * target + j,
      blink: 0,
    });
  }
  return out;
}

describe("fitCalibration", () => {
  it("recovers a known linear map from synthetic calibration data", () => {
    const targets = [0, 0.25, 0.5, 0.75, 1];
    const points: CalibrationPoint[] = targets.map((t) => ({ target: t, features: makeFeatures(t, 12) }));

    const model = fitCalibration(points);
    expect(model).not.toBeNull();
    if (!model) return;

    expect(model.r2).toBeGreaterThan(0.95);
    expect(model.directionAccuracy).toBeGreaterThan(0.9);
    expect(isCalibrationGood(model)).toBe(true);

    // Predict on fresh, jitter-free samples and check it recovers each target.
    for (const t of targets) {
      const [f] = makeFeatures(t, 1, 0);
      const u = predict(model, f!);
      expect(Math.abs(u - t)).toBeLessThan(0.1);
    }
  });

  it("returns null when fewer than 3 distinct targets were used", () => {
    const points: CalibrationPoint[] = [
      { target: 0, features: makeFeatures(0, 20) },
      { target: 1, features: makeFeatures(1, 20) },
    ];
    expect(fitCalibration(points)).toBeNull();
  });

  it("returns null when there are too few usable frames overall", () => {
    const points: CalibrationPoint[] = [
      { target: 0, features: makeFeatures(0, 2) },
      { target: 0.5, features: makeFeatures(0.5, 2) },
      { target: 1, features: makeFeatures(1, 2) },
    ];
    expect(fitCalibration(points)).toBeNull();
  });

  it("flags a calibration whose features don't actually separate by target as not good", () => {
    // Features that barely move with the target at all (the viewer's
    // gaze features stayed roughly centered no matter where the dot
    // was) -- a ridge fit has nothing real to latch onto.
    const flatFeatures = (n: number): GazeFeatures[] =>
      Array.from({ length: n }, (_, i) => {
        const j = (((i * 53) % 7) / 7 - 0.5) * 0.01; // tiny, target-independent wiggle
        return { iris: 0.5 + j, look: j, yaw: j, blink: 0 };
      });
    const targets = [0, 0.5, 1];
    const points: CalibrationPoint[] = targets.map((t) => ({ target: t, features: flatFeatures(12) }));
    const model = fitCalibration(points);
    expect(model).not.toBeNull();
    if (!model) return;
    expect(isCalibrationGood(model)).toBe(false);
  });
});

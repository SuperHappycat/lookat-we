/**
 * src/calibration.ts
 * ==================
 * Per-user gaze calibration. During a calibration run the viewer follows
 * a dot to known horizontal screen positions while the worker reports
 * gaze features for every frame (see calibrationSequence.ts for that
 * sequencing). This fits a ridge regression from those features to
 * screen position, so each person's eye shape, camera placement and
 * habit of turning their head vs. just their eyes are learned rather
 * than assumed.
 *
 * The fitted model is plain JSON, safe to persist (e.g. to localStorage)
 * and hand back to `createGazeTracker().calibrate()` or straight to the
 * worker via `setCalibration`.
 */

import type { CalibrationModel, CalibrationPoint, GazeFeatures } from "./types";
import { classify, featuresToVector, predict } from "./core";

const RIDGE_LAMBDA = 0.5;

/** Drops each point's outlier frames (saccade tail, a missed blink) by
 * keeping the frames closest to that point's median iris position. */
function trimmed(features: GazeFeatures[]): GazeFeatures[] {
  if (features.length < 5) return features;
  const sorted = [...features].sort((a, b) => a.iris - b.iris);
  const med = sorted[Math.floor(sorted.length / 2)]!.iris;
  return [...features]
    .sort((a, b) => Math.abs(a.iris - med) - Math.abs(b.iris - med))
    .slice(0, Math.ceil(features.length * 0.75));
}

/** Solves A x = b for a small dense system (Gaussian elimination, partial pivoting). */
function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[p]![c]!)) p = r;
    [M[c], M[p]] = [M[p]!, M[c]!];
    const pivot = M[c]![c] || 1e-12;
    for (let r = c + 1; r < n; r++) {
      const k = M[r]![c]! / pivot;
      for (let j = c; j <= n; j++) M[r]![j]! -= k * M[c]![j]!;
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r]![n]!;
    for (let j = r + 1; j < n; j++) s -= M[r]![j]! * x[j]!;
    x[r] = s / (M[r]![r] || 1e-12);
  }
  return x;
}

/**
 * Fits a per-user calibration model from a set of (known screen position,
 * observed features) pairs. Needs at least 15 usable frames spread across
 * at least 3 distinct target positions, or returns null.
 */
export function fitCalibration(points: CalibrationPoint[]): CalibrationModel | null {
  const xs: number[][] = [];
  const ys: number[] = [];
  for (const p of points) {
    for (const f of trimmed(p.features)) {
      xs.push(featuresToVector(f));
      ys.push(p.target);
    }
  }
  const usedTargets = new Set(points.filter((p) => p.features.length > 0).map((p) => p.target));
  if (xs.length < 15 || usedTargets.size < 3) return null;

  const d = xs[0]!.length;
  const mean = Array.from({ length: d }, (_, j) => xs.reduce((s, x) => s + x[j]!, 0) / xs.length);
  const std = Array.from({ length: d }, (_, j) =>
    Math.max(1e-6, Math.sqrt(xs.reduce((s, x) => s + (x[j]! - mean[j]!) ** 2, 0) / xs.length)),
  );
  const Z = xs.map((x) => x.map((v, j) => (v - mean[j]!) / std[j]!));
  const yMean = ys.reduce((s, y) => s + y, 0) / ys.length;

  // Ridge normal equations on standardized features: (Z'Z + lambda*I) w = Z'(y - yMean).
  const A = Array.from({ length: d }, (_, i) =>
    Array.from({ length: d }, (_, j) => Z.reduce((s, z) => s + z[i]! * z[j]!, 0) + (i === j ? RIDGE_LAMBDA : 0)),
  );
  const b = Array.from({ length: d }, (_, i) => Z.reduce((s, z, k) => s + z[i]! * (ys[k]! - yMean), 0));
  const weights = solve(A, b);

  const model: CalibrationModel = { mean, std, weights, bias: yMean, r2: 0, meanAbsError: 0, directionAccuracy: 0 };

  let ssRes = 0;
  let ssTot = 0;
  let absErr = 0;
  for (let k = 0; k < Z.length; k++) {
    const pred = yMean + Z[k]!.reduce((s, z, j) => s + z * weights[j]!, 0);
    ssRes += (ys[k]! - pred) ** 2;
    ssTot += (ys[k]! - yMean) ** 2;
    absErr += Math.abs(ys[k]! - pred);
  }
  model.r2 = ssTot > 0 ? 1 - ssRes / ssTot : 0;
  model.meanAbsError = absErr / Z.length;

  let agree = 0;
  let total = 0;
  for (const p of points) {
    for (const f of p.features) {
      total++;
      if (classify(predict(model, f)) === classify(p.target)) agree++;
    }
  }
  model.directionAccuracy = total ? agree / total : 0;
  return model;
}

/** Good enough to rely on? Below this, re-running calibration is recommended. */
export function isCalibrationGood(model: CalibrationModel): boolean {
  return model.r2 >= 0.6 && model.directionAccuracy >= 0.75;
}

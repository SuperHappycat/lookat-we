/**
 * src/core.ts
 * ===========
 * The one shared module for landmark indices, feature extraction,
 * calibrated prediction and Left/Center/Right classification. Both the
 * worker (src/worker.ts, runtime per-frame classification) and the
 * calibration fitter (src/calibration.ts, scoring fit quality) import
 * this instead of each keeping their own copy.
 */

import type { CalibrationModel, GazeDirection, GazeFeatures } from "./types";

// Face-mesh landmark indices (canonical MediaPipe Face Landmarker topology).
export const LANDMARK = {
  rEyeOuter: 33, // subject's right eye, image-left corner
  rEyeInner: 133,
  lEyeInner: 362, // subject's left eye, image-left corner
  lEyeOuter: 263,
  rIris: 468,
  lIris: 473,
  noseTip: 1,
  faceEdgeR: 234, // image-left cheek edge
  faceEdgeL: 454,
} as const;

export const BLINK_THRESHOLD = 0.55;

// Screen-fraction thresholds (0 = left edge, 1 = right edge). The middle
// 28% counts as Center.
export const LEFT_BELOW = 0.36;
export const RIGHT_ABOVE = 0.64;
export const HYSTERESIS = 0.02;

/** Minimal landmark/blendshape shapes so this module has no runtime
 * dependency on @mediapipe/tasks-vision's types. */
export interface Landmark {
  x: number;
  y: number;
  z?: number;
}

export interface Blendshape {
  categoryName: string;
  score: number;
}

/** Projects the iris center onto the corner-to-corner axis: 0 at corner
 * `a`, 1 at corner `b`. Using the projection (not raw x) keeps it stable
 * under head roll. */
function horizontalRatio(lm: Landmark[], a: number, b: number, iris: number): number {
  const pa = lm[a]!;
  const pb = lm[b]!;
  const pi = lm[iris]!;
  const ax = pa.x;
  const ay = pa.y;
  const vx = pb.x - ax;
  const vy = pb.y - ay;
  const len2 = vx * vx + vy * vy;
  if (len2 < 1e-8) return 0.5;
  return ((pi.x - ax) * vx + (pi.y - ay) * vy) / len2;
}

/** Frames are NOT mirrored: in the raw camera image the subject's right
 * eye is on the image's left. Looking toward the screen's left moves the
 * irises toward image +x. */
export function extractFeatures(lm: Landmark[], blend: Blendshape[]): GazeFeatures {
  const rRatio = horizontalRatio(lm, LANDMARK.rEyeOuter, LANDMARK.rEyeInner, LANDMARK.rIris);
  const lRatio = horizontalRatio(lm, LANDMARK.lEyeInner, LANDMARK.lEyeOuter, LANDMARK.lIris);
  const iris = (rRatio + lRatio) / 2;

  const b: Record<string, number> = {};
  for (const c of blend) b[c.categoryName] = c.score;
  // Positive = eyes turned toward the subject's left (= screen left).
  const look = ((b.eyeLookOutLeft ?? 0) - (b.eyeLookInLeft ?? 0) + (b.eyeLookInRight ?? 0) - (b.eyeLookOutRight ?? 0)) / 2;

  const edgeL = lm[LANDMARK.faceEdgeR]!.x;
  const edgeR = lm[LANDMARK.faceEdgeL]!.x;
  const width = Math.max(1e-4, edgeR - edgeL);
  const yaw = (lm[LANDMARK.noseTip]!.x - (edgeL + edgeR) / 2) / width;

  const blink = Math.max(b.eyeBlinkLeft ?? 0, b.eyeBlinkRight ?? 0);
  return { iris, look, yaw, blink };
}

export function featuresToVector(f: GazeFeatures): number[] {
  return [f.iris, f.look, f.yaw];
}

/**
 * Packs face-mesh landmarks into a flat, transferable buffer of
 * normalized x/y pairs: [x0, y0, x1, y1, ...] (z is dropped -- unused by
 * the gaze pipeline and unneeded for a 2D face-mesh rendering).
 *
 * Points are in unmirrored camera coordinates, the same space `lm` is
 * already in: see extractFeatures's doc comment above (the subject's
 * right eye appears on the image's left).
 */
export function packLandmarksXY(lm: Landmark[]): Float32Array {
  const out = new Float32Array(lm.length * 2);
  for (let i = 0; i < lm.length; i++) {
    const p = lm[i]!;
    out[i * 2] = p.x;
    out[i * 2 + 1] = p.y;
  }
  return out;
}

/**
 * Predicts the raw (pre-smoothing) horizontal screen fraction from a
 * fitted calibration model. This is the single copy of what used to be
 * duplicated by hand between the worker and the calibration fitter.
 */
export function predict(model: CalibrationModel, f: GazeFeatures): number {
  const x = featuresToVector(f);
  let u = model.bias;
  for (let i = 0; i < x.length; i++) {
    u += model.weights[i]! * ((x[i]! - model.mean[i]!) / model.std[i]!);
  }
  return u;
}

/** Tracks the observed range of the raw signal across a run, for
 * `predictUncalibrated`'s self-calibrating fallback. */
export interface ObservedRange {
  minRaw: number | null;
  maxRaw: number | null;
}

/**
 * Uncalibrated fallback prediction: iris moves toward image +x (ratio up)
 * and the nose toward image +x (yaw up) when looking at the screen's
 * left, so both push the raw signal down. Stretched over the observed
 * range for this run (mutates `range` in place).
 */
export function predictUncalibrated(f: GazeFeatures, range: ObservedRange): number {
  const raw = 1 - f.iris - 0.5 * f.yaw;
  if (range.minRaw === null || raw < range.minRaw) range.minRaw = raw;
  if (range.maxRaw === null || raw > range.maxRaw) range.maxRaw = raw;
  const spread = range.maxRaw - range.minRaw;
  if (spread < 0.08) return 0.5 + (raw - 0.5) * 2.5;
  return 0.1 + (0.8 * (raw - range.minRaw)) / spread;
}

/**
 * Classifies a screen-fraction value into Left / Center / Right.
 *
 * Pass `prev` with a nonzero `hysteresis` for live smoothing: the bands
 * become sticky around whichever direction was last reported, resisting
 * flicker right at a boundary. Omit both (or pass hysteresis = 0) for a
 * stateless classification, e.g. scoring calibration fit quality against
 * each known target.
 */
export function classify(u: number, prev: GazeDirection = "Center", hysteresis = 0): GazeDirection {
  const left = prev === "Left" ? LEFT_BELOW + hysteresis : LEFT_BELOW - hysteresis;
  const right = prev === "Right" ? RIGHT_ABOVE - hysteresis : RIGHT_ABOVE + hysteresis;
  return u < left ? "Left" : u > right ? "Right" : "Center";
}

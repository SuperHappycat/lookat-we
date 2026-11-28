/**
 * src/calibrationSequence.ts
 * ===========================
 * The calibration dot sequence: where the dot goes, how long it settles
 * before capturing, how long (and how many frames) it captures at each
 * point, and the blink-rejection rule while capturing.
 *
 * This is the one piece extracted from the original React calibration
 * component, rewritten framework-free: no React, no DOM rendering, no
 * routing, no app or visitor state of any kind. A host UI (see
 * examples/basic.html) owns drawing the dot; this module only owns the
 * timing and feature-collection logic, driven through createGazeTracker()
 * .calibrate() in index.ts.
 */

import type { CalibrationPoint, GazeFeatures } from "./types";

export interface CalibrationTarget {
  /** 0 = left edge, 1 = right edge. Also used as the fit target. */
  x: number;
  /** 0 = top edge, 1 = bottom edge. Vertical position only steers where
   * the dot is drawn on screen (v0.1 fits horizontal gaze only). */
  y: number;
}

/**
 * Dot positions as fractions of the viewport. Center first (easy start),
 * then the horizontal extremes, then a few off-center points; the
 * extremes matter most for the Left/Right decision so there are more
 * samples near them than in the middle.
 */
export const DEFAULT_CALIBRATION_TARGETS: CalibrationTarget[] = [
  { x: 0.5, y: 0.5 },
  { x: 0.1, y: 0.5 },
  { x: 0.9, y: 0.5 },
  { x: 0.3, y: 0.35 },
  { x: 0.7, y: 0.65 },
  { x: 0.1, y: 0.3 },
  { x: 0.9, y: 0.7 },
  { x: 0.5, y: 0.35 },
];

export interface CalibrationTiming {
  /** Eyes travelling to the new dot -- not recorded. */
  settleMs: number;
  captureMs: number;
  /** On slow devices a fixed capture window may yield only a few frames;
   * keep the dot up (up to maxCaptureMs) until each target has at least
   * this many samples to fit on. */
  minFramesPerTarget: number;
  maxCaptureMs: number;
  blinkReject: number;
}

export const DEFAULT_CALIBRATION_TIMING: CalibrationTiming = {
  settleMs: 700,
  captureMs: 1000,
  minFramesPerTarget: 8,
  maxCaptureMs: 3000,
  blinkReject: 0.45,
};

export type CalibrationPhase = "settle" | "capture";

export interface RunCalibrationSequenceOptions {
  /** Subscribes to the live feature stream; call the returned
   * unsubscribe function to stop listening. Only frames with
   * `eyesDetected` and `features.blink` below the reject threshold are
   * kept for fitting. */
  subscribeFeatures: (handler: (features: GazeFeatures, eyesDetected: boolean) => void) => () => void;
  /** Called whenever the dot should move or change phase, so a host UI
   * can render it. */
  onPoint?: (point: CalibrationTarget, index: number, total: number, phase: CalibrationPhase) => void;
  /** Polled between steps; once true the sequence stops early and
   * returns whatever points were already collected. */
  isCancelled?: () => boolean;
  timing?: Partial<CalibrationTiming>;
  /** Injectable for tests; defaults to a real setTimeout-based sleep. */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable for tests; defaults to performance.now() / Date.now(). */
  now?: () => number;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const defaultNow = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

/**
 * Runs the dot sequence end to end and returns the collected
 * CalibrationPoints, ready to pass to `fitCalibration`. Framework-free:
 * all screen drawing happens in the `onPoint` callback the caller
 * supplies.
 */
export async function runCalibrationSequence(
  targets: CalibrationTarget[],
  options: RunCalibrationSequenceOptions,
): Promise<CalibrationPoint[]> {
  const timing: CalibrationTiming = { ...DEFAULT_CALIBRATION_TIMING, ...options.timing };
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? defaultNow;
  const cancelled = () => options.isCancelled?.() ?? false;

  const points: CalibrationPoint[] = [];
  for (let i = 0; i < targets.length; i++) {
    const target = targets[i]!;
    options.onPoint?.(target, i, targets.length, "settle");
    await sleep(timing.settleMs);
    if (cancelled()) return points;

    const features: GazeFeatures[] = [];
    const unsubscribe = options.subscribeFeatures((f, eyesDetected) => {
      if (eyesDetected && f.blink < timing.blinkReject) features.push(f);
    });

    options.onPoint?.(target, i, targets.length, "capture");
    const captureStart = now();
    await sleep(timing.captureMs);
    while (!cancelled() && features.length < timing.minFramesPerTarget && now() - captureStart < timing.maxCaptureMs) {
      await sleep(100);
    }
    unsubscribe();
    if (cancelled()) return points;

    points.push({ target: target.x, features });
  }
  return points;
}

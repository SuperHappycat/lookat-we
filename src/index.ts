/**
 * src/index.ts
 * ============
 * The public, framework-free API: createGazeTracker().
 *
 *   const tracker = createGazeTracker({ video });
 *   await tracker.start();
 *   tracker.on("gaze", ({ direction, x, confidence, t }) => { ... });
 *   await tracker.calibrate();   // optional, but recommended -- see README
 *   tracker.stop();
 */

import { GazeWorkerClient, openWebcam, resolveAssetBase } from "./client";
import { fitCalibration, isCalibrationGood } from "./calibration";
import {
  DEFAULT_CALIBRATION_TARGETS,
  DEFAULT_CALIBRATION_TIMING,
  runCalibrationSequence,
  type CalibrationPhase,
  type CalibrationTarget,
  type CalibrationTiming,
} from "./calibrationSequence";
import { classify } from "./core";
import type { AssetBase, CalibrationModel, SmoothingOptions, WorkerStatus } from "./types";

export type GazeDirection3 = "left" | "center" | "right";

export interface GazeEvent {
  direction: GazeDirection3;
  /** Estimated horizontal gaze, 0 = screen left edge, 1 = right edge. */
  x: number;
  /** 0.2-1.0; low when uncalibrated or near a blink, 1.0 once calibrated. */
  confidence: number;
  /** Seconds, from the worker's clock (not wall-clock epoch time). */
  t: number;
}

export type GazeEventHandler = (event: GazeEvent) => void;

export interface GazeTrackerOptions {
  /** An existing <video> element to read frames from (e.g. one you
   * already show as a webcam preview). If omitted, a hidden <video> is
   * created and attached to a fresh getUserMedia() stream. */
  video?: HTMLVideoElement;
  /** MediaPipe asset locations; see resolveAssetBase() in src/client.ts.
   * Defaults to the official MediaPipe CDN. */
  assetBase?: string | Partial<AssetBase>;
  /** One-Euro filter tuning for the smoothing stage. */
  smoothing?: SmoothingOptions;
}

export interface GazeTracker {
  /** Loads the model, opens the webcam (unless `video` was supplied with
   * its own stream already attached) and starts the frame pump. */
  start(): Promise<void>;
  /** Stops the frame pump, releases the webcam (if this tracker opened
   * it) and terminates the worker. */
  stop(): void;
  /**
   * Runs the calibration dot sequence and fits a per-user model from it.
   * `points` defaults to DEFAULT_CALIBRATION_TARGETS; pass `onPoint` to
   * draw the dot (and optionally react to its settle/capture phase).
   * Returns null if too few usable frames were captured -- call again,
   * or carry on uncalibrated.
   */
  calibrate(
    points?: CalibrationTarget[],
    onPoint?: (point: CalibrationTarget, index: number, total: number, phase: CalibrationPhase) => void,
  ): Promise<CalibrationModel | null>;
  /** Subscribes to classified gaze samples. Returns an unsubscribe function. */
  on(event: "gaze", handler: GazeEventHandler): () => void;
  getStatus(): { status: WorkerStatus; error: string | null };
}

export function createGazeTracker(options: GazeTrackerOptions = {}): GazeTracker {
  const client = new GazeWorkerClient({ assetBase: options.assetBase, smoothing: options.smoothing });
  const gazeListeners = new Set<GazeEventHandler>();

  let video: HTMLVideoElement | null = options.video ?? null;
  let ownsVideo = false;
  let stream: MediaStream | null = null;
  let stopPump: (() => void) | null = null;

  client.subscribe((msg) => {
    if (msg.type !== "result") return;
    const { sample } = msg;
    if (!sample.eyesDetected || sample.direction === "Unknown" || sample.screenX === null) return;
    const event: GazeEvent = {
      direction: sample.direction.toLowerCase() as GazeDirection3,
      x: sample.screenX,
      confidence: sample.confidence,
      t: sample.timestamp,
    };
    gazeListeners.forEach((handler) => handler(event));
  });

  async function start(): Promise<void> {
    client.preload();
    if (!video) {
      video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      ownsVideo = true;
    }
    if (!video.srcObject) {
      stream = await openWebcam();
      video.srcObject = stream;
      await video.play();
    }
    stopPump = client.startFramePump(video);
  }

  function stop(): void {
    stopPump?.();
    stopPump = null;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    if (ownsVideo) video = null;
    client.terminate();
  }

  async function calibrate(
    points: CalibrationTarget[] = DEFAULT_CALIBRATION_TARGETS,
    onPoint?: (point: CalibrationTarget, index: number, total: number, phase: CalibrationPhase) => void,
  ): Promise<CalibrationModel | null> {
    // Collect raw features without a previous calibration's influence on
    // the live signal; features themselves don't depend on it.
    client.setCalibration(null);
    client.resetSmoothing();

    const collected = await runCalibrationSequence(points, {
      subscribeFeatures: (handler) =>
        client.subscribe((msg) => {
          if (msg.type === "result" && msg.features) handler(msg.features, msg.sample.eyesDetected);
        }),
      onPoint,
    });

    const model = fitCalibration(collected);
    if (model) {
      client.setCalibration(model);
      client.resetSmoothing();
    }
    return model;
  }

  function on(_event: "gaze", handler: GazeEventHandler): () => void {
    gazeListeners.add(handler);
    return () => gazeListeners.delete(handler);
  }

  return { start, stop, calibrate, on, getStatus: () => client.getStatus() };
}

// ---- re-exports for anyone who wants the lower-level pieces -------------

export { classify, fitCalibration, isCalibrationGood, resolveAssetBase };
export { DEFAULT_CALIBRATION_TARGETS, DEFAULT_CALIBRATION_TIMING, runCalibrationSequence };
export { OneEuroFilter } from "./oneEuro";
export type { CalibrationPhase, CalibrationTarget, CalibrationTiming };
export type { AssetBase, CalibrationModel, CalibrationPoint, GazeDirection, GazeFeatures, GazeSample, SmoothingOptions, WorkerStatus } from "./types";

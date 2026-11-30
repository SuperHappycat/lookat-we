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

/**
 * Normalized x/y pairs for all 478 MediaPipe face-mesh landmarks, packed
 * as [x0, y0, x1, y1, ...] (length 956), x and y each 0..1. Z is dropped.
 *
 * Points are in unmirrored camera coordinates: as in the raw camera
 * image (and unlike a typical mirrored webcam preview), the subject's
 * right eye appears on the image's left -- see core.ts's extractFeatures
 * doc comment.
 *
 * A fresh Float32Array every call (transferred from the worker, not
 * copied) -- don't retain a reference past the current callback.
 */
export type LandmarksEventHandler = (points: Float32Array) => void;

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
  /** When true, the worker also computes and posts per-frame face-mesh
   * landmarks, delivered via `on("landmarks", ...)` (see
   * LandmarksEventHandler). Default false -- when omitted/false, nothing
   * extra is computed or sent. */
  landmarks?: boolean;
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
   * or carry on uncalibrated. Also returns null (and installs nothing)
   * if stop() or another calibrate() call interrupts this one.
   */
  calibrate(
    points?: CalibrationTarget[],
    onPoint?: (point: CalibrationTarget, index: number, total: number, phase: CalibrationPhase) => void,
  ): Promise<CalibrationModel | null>;
  /** Subscribes to classified gaze samples. Returns an unsubscribe function. */
  on(event: "gaze", handler: GazeEventHandler): () => void;
  /** Subscribes to per-frame face-mesh landmarks. Only fires when the
   * `landmarks` tracker option is true. Returns an unsubscribe function. */
  on(event: "landmarks", handler: LandmarksEventHandler): () => void;
  getStatus(): { status: WorkerStatus; error: string | null };
}

export function createGazeTracker(options: GazeTrackerOptions = {}): GazeTracker {
  const client = new GazeWorkerClient({
    assetBase: options.assetBase,
    smoothing: options.smoothing,
    landmarks: options.landmarks,
  });
  const gazeListeners = new Set<GazeEventHandler>();
  const landmarksListeners = new Set<LandmarksEventHandler>();

  let video: HTMLVideoElement | null = options.video ?? null;
  let ownsVideo = false;
  let stream: MediaStream | null = null;
  let stopPump: (() => void) | null = null;
  /** Bumped by stop() and by each calibrate() call, so an in-flight
   * calibration run can tell it has been superseded. */
  let calibrationRun = 0;

  client.subscribe((msg) => {
    if (msg.type !== "result") return;
    if (msg.landmarks) landmarksListeners.forEach((handler) => handler(msg.landmarks!));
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
      try {
        await video.play();
      } catch (err) {
        // Don't leave the camera light on for a stream nobody will read.
        releaseStream();
        throw err;
      }
    }
    stopPump = client.startFramePump(video);
  }

  /** Stops the webcam stream this tracker opened (if any) and detaches it
   * from the video, so a later start() opens a fresh one instead of
   * pumping frames from the dead stream. A caller-supplied stream is
   * left alone. */
  function releaseStream(): void {
    if (!stream) return;
    stream.getTracks().forEach((t) => t.stop());
    if (video && video.srcObject === stream) video.srcObject = null;
    stream = null;
  }

  function stop(): void {
    calibrationRun++;
    stopPump?.();
    stopPump = null;
    releaseStream();
    if (ownsVideo) video = null;
    client.terminate();
  }

  async function calibrate(
    points: CalibrationTarget[] = DEFAULT_CALIBRATION_TARGETS,
    onPoint?: (point: CalibrationTarget, index: number, total: number, phase: CalibrationPhase) => void,
  ): Promise<CalibrationModel | null> {
    // Collect raw features without a previous calibration's influence on
    // the live signal; features themselves don't depend on it.
    const run = ++calibrationRun;
    const cancelled = () => run !== calibrationRun;
    client.setCalibration(null);
    client.resetSmoothing();

    const collected = await runCalibrationSequence(points, {
      subscribeFeatures: (handler) =>
        client.subscribe((msg) => {
          if (msg.type === "result" && msg.features) handler(msg.features, msg.sample.eyesDetected);
        }),
      onPoint,
      isCancelled: cancelled,
    });
    if (cancelled()) return null;

    const model = fitCalibration(collected);
    if (model) {
      client.setCalibration(model);
      client.resetSmoothing();
    }
    return model;
  }

  function on(event: "gaze", handler: GazeEventHandler): () => void;
  function on(event: "landmarks", handler: LandmarksEventHandler): () => void;
  function on(event: "gaze" | "landmarks", handler: GazeEventHandler | LandmarksEventHandler): () => void {
    if (event === "landmarks") {
      const h = handler as LandmarksEventHandler;
      landmarksListeners.add(h);
      return () => landmarksListeners.delete(h);
    }
    const h = handler as GazeEventHandler;
    gazeListeners.add(h);
    return () => gazeListeners.delete(h);
  }

  return { start, stop, calibrate, on, getStatus: () => client.getStatus() };
}

// ---- re-exports for anyone who wants the lower-level pieces -------------

export { classify, fitCalibration, isCalibrationGood, resolveAssetBase };
export { DEFAULT_CALIBRATION_TARGETS, DEFAULT_CALIBRATION_TIMING, runCalibrationSequence };
export { OneEuroFilter } from "./oneEuro";
export type { CalibrationPhase, CalibrationTarget, CalibrationTiming };
export type { AssetBase, CalibrationModel, CalibrationPoint, GazeDirection, GazeFeatures, GazeSample, SmoothingOptions, WorkerStatus } from "./types";

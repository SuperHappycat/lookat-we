/**
 * src/types.ts
 * ============
 * Shared types for the gaze pipeline: features, samples, calibration
 * models, and the worker <-> main-thread message protocol.
 */

/** Internal (capitalized) direction used by the core classifier and the
 * worker protocol. The public API (see index.ts) maps this to the
 * lowercase 'left' | 'center' | 'right' union callers consume. */
export type GazeDirection = "Left" | "Center" | "Right" | "Unknown";

export interface GazeSample {
  timestamp: number;
  direction: GazeDirection;
  /** Estimated horizontal gaze, 0 = screen left edge, 1 = right edge. */
  screenX: number | null;
  eyesDetected: boolean;
  confidence: number;
}

/** Per-frame features derived from the face-landmark model's output. */
export interface GazeFeatures {
  /** Iris position between the eye corners, averaged over both eyes. */
  iris: number;
  /** Model eye-look blendshapes combined into one signed value; positive
   * means the eyes are turned toward the subject's (and the screen's)
   * left. */
  look: number;
  /** Head-turn proxy: nose offset from face center, scaled by face width. */
  yaw: number;
  /** Max eye-blink blendshape score. */
  blink: number;
}

export interface CalibrationModel {
  mean: number[];
  std: number[];
  weights: number[];
  bias: number;
  /** Fit quality on the calibration data. */
  r2: number;
  meanAbsError: number; // in screen fractions
  directionAccuracy: number; // 0-1, Left/Center/Right agreement per target
}

export interface CalibrationPoint {
  target: number; // 0 = left edge, 1 = right edge
  features: GazeFeatures[];
}

export type WorkerStatus = "loading" | "ready" | "error";

/** The asset locations the worker needs: the MediaPipe Tasks Vision JS
 * bundle, its WASM loader + binary, and the face landmark model. All four
 * are plain URLs so the worker can fetch them with a dynamic import() /
 * fetch(), independent of whatever bundler the consuming app uses. */
export interface AssetBase {
  visionBundleUrl: string;
  wasmLoaderUrl: string;
  wasmBinaryUrl: string;
  modelUrl: string;
}

export interface SmoothingOptions {
  minCutoff?: number;
  beta?: number;
  dCutoff?: number;
}

// ---- worker <-> main-thread message protocol ------------------------------

export type WorkerInboundMessage =
  | { type: "init"; assetBase: AssetBase; delegate: "auto" | "GPU" | "CPU"; smoothing?: SmoothingOptions }
  | { type: "reset" }
  | { type: "setCalibration"; calibration: CalibrationModel | null }
  | { type: "frame"; bitmap: ImageBitmap };

export type WorkerOutboundMessage =
  | { type: "ready"; delegate: "GPU" | "CPU"; warmupMs: number; bench: { gpuMs?: number; cpuMs?: number } }
  | { type: "error"; message: string }
  | { type: "skipped" }
  | { type: "result"; sample: GazeSample; features: GazeFeatures | null; inferenceMs: number };

/** Alias kept for readability at call sites that only ever receive
 * worker -> main messages. */
export type WorkerMessage = WorkerOutboundMessage;

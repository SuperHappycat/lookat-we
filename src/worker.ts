/**
 * src/worker.ts
 * =============
 * The whole gaze pipeline, off the main thread, in a module worker:
 *
 *   ImageBitmap frame
 *     -> MediaPipe Face Landmarker (478 face landmarks incl. 10 iris
 *        points, plus 52 ARKit-style blendshapes such as eyeLookInLeft /
 *        eyeBlinkRight), on whichever of the GPU / CPU delegates
 *        benchmarks faster on this device
 *     -> per-frame gaze features (src/core.ts: extractFeatures)
 *     -> horizontal screen position, from the per-user calibration model
 *        (src/core.ts: predict) or a self-calibrating fallback
 *        (predictUncalibrated) when calibration was skipped
 *     -> One-Euro smoothing (src/oneEuro.ts) -> Left / Center / Right
 *        classification (src/core.ts: classify).
 *
 * Message protocol -- see src/types.ts (WorkerInboundMessage /
 * WorkerOutboundMessage). Every "frame" message gets exactly one reply
 * ("result", "skipped" or "error"), so the main thread should keep
 * exactly one frame in flight (src/client.ts's frame pump does this).
 *
 * Frames are NOT mirrored: see src/core.ts's extractFeatures doc comment.
 */

import type { FaceLandmarker as FaceLandmarkerType } from "@mediapipe/tasks-vision";
import {
  BLINK_THRESHOLD,
  classify,
  extractFeatures,
  HYSTERESIS,
  packLandmarksXY,
  predict,
  predictUncalibrated,
  type ObservedRange,
} from "./core";
import { OneEuroFilter } from "./oneEuro";
import type { AssetBase, CalibrationModel, GazeDirection, GazeSample, SmoothingOptions, WorkerInboundMessage } from "./types";

// `FaceLandmarkerType` is a type-only import (no runtime dependency on
// @mediapipe/tasks-vision here -- the actual class is loaded at runtime
// from `assetBase.visionBundleUrl`, see createLandmarker below). Used as
// a type, it already denotes the instance shape.
type Landmarker = FaceLandmarkerType;

let landmarker: Landmarker | null = null;
let delegate: "GPU" | "CPU" | null = null;
let calibration: CalibrationModel | null = null;
let busy = false;
let smoothingOptions: SmoothingOptions | undefined;
let landmarksEnabled = false;

class GazeState {
  filter: OneEuroFilter;
  direction: GazeDirection = "Center";
  // Self-calibrating fallback (no calibration model): track the observed
  // range of the raw signal.
  range: ObservedRange = { minRaw: null, maxRaw: null };

  constructor() {
    this.filter = new OneEuroFilter(smoothingOptions);
  }
}
let gaze = new GazeState();

async function createLandmarker(useGpu: boolean, base: AssetBase): Promise<Landmarker> {
  const { FaceLandmarker } = (await import(/* @vite-ignore */ base.visionBundleUrl)) as {
    FaceLandmarker: typeof FaceLandmarkerType;
  };
  // MediaPipe's WASM loader clears the global ModuleFactory once an
  // instance is built, and a module import() only evaluates once -- so
  // re-register it here, or the second instance (GPU vs CPU benchmark)
  // fails to start.
  (self as unknown as { ModuleFactory: unknown }).ModuleFactory = (
    (await import(/* @vite-ignore */ base.wasmLoaderUrl)) as { default: unknown }
  ).default;
  return FaceLandmarker.createFromOptions(
    { wasmLoaderPath: base.wasmLoaderUrl, wasmBinaryPath: base.wasmBinaryUrl },
    {
      baseOptions: { modelAssetPath: base.modelUrl, delegate: useGpu ? "GPU" : "CPU" },
      runningMode: "VIDEO",
      numFaces: 1,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: false,
      minFaceDetectionConfidence: 0.5,
      minFacePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    },
  );
}

let lastTimestampMs = 0;
function nextTimestampMs(): number {
  // detectForVideo() requires strictly increasing timestamps.
  lastTimestampMs = Math.max(lastTimestampMs + 1, Math.round(performance.now()));
  return lastTimestampMs;
}

function timeInference(lm: Landmarker, runs: number): number {
  const img = new ImageData(256, 256);
  const t0 = performance.now();
  for (let i = 0; i < runs; i++) lm.detectForVideo(img as unknown as ImageBitmap, nextTimestampMs());
  return (performance.now() - t0) / runs;
}

// A GPU this slow per frame is likely a software/blocklisted one, where
// the CPU (XNNPACK) path is often faster -- worth benchmarking both.
const GPU_SUSPECT_MS = 20;

interface InitResult {
  warmupMs: number;
  bench: { gpuMs?: number; cpuMs?: number };
}

/**
 * delegatePref: "auto" benchmarks GPU (and CPU too, if the GPU looks
 * slow) and keeps the faster; "GPU"/"CPU" reuse an earlier choice
 * without re-benchmarking.
 */
async function init(base: AssetBase, delegatePref: "auto" | "GPU" | "CPU"): Promise<InitResult> {
  const t0 = performance.now();
  const bench: { gpuMs?: number; cpuMs?: number } = {};

  let gpu: Landmarker | null = null;
  if (delegatePref !== "CPU") {
    try {
      gpu = await createLandmarker(true, base);
      // The first inferences compile shaders / allocate tensors and are
      // several times slower than steady state -- pay that now, not on
      // the first real frame of a run.
      timeInference(gpu, 2);
      bench.gpuMs = timeInference(gpu, 3);
    } catch (err) {
      console.warn("GPU delegate unavailable, falling back to CPU:", err);
      gpu = null;
    }
  }

  let cpu: Landmarker | null = null;
  if (!gpu || (delegatePref === "auto" && (bench.gpuMs ?? 0) > GPU_SUSPECT_MS)) {
    cpu = await createLandmarker(false, base);
    timeInference(cpu, 2);
    bench.cpuMs = timeInference(cpu, 3);
  }

  if (gpu && cpu) {
    const keepGpu = (bench.gpuMs ?? Infinity) <= (bench.cpuMs ?? Infinity);
    (keepGpu ? cpu : gpu).close();
    landmarker = keepGpu ? gpu : cpu;
    delegate = keepGpu ? "GPU" : "CPU";
  } else {
    landmarker = gpu ?? cpu;
    delegate = gpu ? "GPU" : "CPU";
  }
  return { warmupMs: performance.now() - t0, bench };
}

interface FrameResult {
  sample: GazeSample;
  features: ReturnType<typeof extractFeatures> | null;
  /** Only set when `landmarksEnabled` and a face was detected -- see
   * WorkerOutboundMessage's "result" variant in src/types.ts. */
  landmarks?: Float32Array;
  inferenceMs: number;
}

function processFrame(bitmap: ImageBitmap): FrameResult {
  const t0 = performance.now();
  const result = landmarker!.detectForVideo(bitmap, nextTimestampMs());
  const inferenceMs = performance.now() - t0;
  const now = performance.now() / 1000;

  const lm = result.faceLandmarks?.[0];
  if (!lm || lm.length < 478) {
    return {
      sample: { timestamp: now, direction: "Unknown", screenX: null, eyesDetected: false, confidence: 0 },
      features: null,
      inferenceMs,
    };
  }

  const landmarks = landmarksEnabled ? packLandmarksXY(lm) : undefined;

  const features = extractFeatures(lm, result.faceBlendshapes?.[0]?.categories ?? []);
  if (features.blink > BLINK_THRESHOLD) {
    return {
      sample: { timestamp: now, direction: "Unknown", screenX: null, eyesDetected: true, confidence: 0.2 },
      features,
      landmarks,
      inferenceMs,
    };
  }

  const rawU = calibration ? predict(calibration, features) : predictUncalibrated(features, gaze.range);
  const u = gaze.filter.filter(rawU, now);
  const direction = classify(u, gaze.direction, HYSTERESIS);
  gaze.direction = direction;
  return {
    sample: {
      timestamp: now,
      direction,
      screenX: Math.max(0, Math.min(1, u)),
      eyesDetected: true,
      confidence: calibration ? 1.0 : 0.6,
    },
    features,
    landmarks,
    inferenceMs,
  };
}

self.onmessage = async (e: MessageEvent<WorkerInboundMessage>) => {
  const msg = e.data;

  if (msg.type === "init") {
    smoothingOptions = msg.smoothing;
    landmarksEnabled = msg.landmarks ?? false;
    try {
      const { warmupMs, bench } = await init(msg.assetBase, msg.delegate ?? "auto");
      self.postMessage({ type: "ready", delegate, warmupMs, bench });
    } catch (err) {
      self.postMessage({ type: "error", message: err instanceof Error ? err.message : String(err) });
    }
    return;
  }

  if (msg.type === "reset") {
    gaze = new GazeState();
    return;
  }

  if (msg.type === "setCalibration") {
    calibration = msg.calibration ?? null;
    gaze = new GazeState();
    return;
  }

  if (msg.type === "frame") {
    const bitmap = msg.bitmap;
    if (!landmarker || busy) {
      bitmap?.close?.();
      self.postMessage({ type: "skipped" });
      return;
    }
    busy = true;
    try {
      const result = processFrame(bitmap);
      // `lib` has no "webworker", so `self` types as Window and its
      // 2-arg postMessage overload expects a targetOrigin, not a
      // transfer list -- cast to the real (DedicatedWorkerGlobalScope)
      // signature for this one transferring call.
      (self.postMessage as (message: unknown, transfer?: Transferable[]) => void)(
        { type: "result", ...result },
        result.landmarks ? [result.landmarks.buffer] : [],
      );
    } catch (err) {
      self.postMessage({ type: "error", message: err instanceof Error ? err.message : String(err) });
    } finally {
      bitmap?.close?.();
      busy = false;
    }
  }
};

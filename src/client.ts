/**
 * src/client.ts
 * =============
 * Worker lifecycle (src/worker.ts) plus the frame pump that feeds it
 * webcam frames. Framework-free: no "use client" directive, no bundler
 * path aliases, no app-specific localStorage keys or asset paths -- the
 * worker URL is resolved via `new URL("./worker.js", import.meta.url)`
 * so any bundler (or none, for a plain <script type="module">) can place
 * it correctly, and the MediaPipe asset locations are configurable (see
 * `AssetBase` / `resolveAssetBase`).
 *
 * Self-tuning: the pump measures how long the worker takes per frame
 * and, in the background while tracking runs, adapts both how often it
 * sends frames and how large they are -- dropping resolution on slow
 * machines, raising it on fast ones. The worker also benchmarks the GPU
 * vs CPU inference backends on first load. The settings it converges on
 * are remembered in localStorage (when available), so the next run
 * starts already tuned.
 */

import type { AssetBase, CalibrationModel, SmoothingOptions, WorkerOutboundMessage, WorkerStatus } from "./types";

// ---- default asset locations -------------------------------------------

const MEDIAPIPE_VERSION = "1.1.0";
const MEDIAPIPE_CDN_BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}`;

/**
 * The official MediaPipe CDN locations for the Tasks Vision JS bundle,
 * its WASM loader + binary, and a float16 Face Landmarker model. Good
 * enough to get started with no setup; self-host these (e.g. copy them
 * into your own `public/` the way @mediapipe/tasks-vision ships them)
 * and pass `assetBase` to avoid depending on third-party CDNs in
 * production.
 */
export const DEFAULT_ASSET_BASE: AssetBase = {
  visionBundleUrl: `${MEDIAPIPE_CDN_BASE}/vision_bundle.mjs`,
  wasmLoaderUrl: `${MEDIAPIPE_CDN_BASE}/wasm/vision_wasm_module_internal.js`,
  wasmBinaryUrl: `${MEDIAPIPE_CDN_BASE}/wasm/vision_wasm_module_internal.wasm`,
  modelUrl: "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/latest/face_landmarker.task",
};

/**
 * Resolves the asset locations the worker needs.
 *  - omitted -> DEFAULT_ASSET_BASE (official MediaPipe CDN)
 *  - a string -> treated as a base directory URL containing
 *    `vision_bundle.mjs`, `wasm/vision_wasm_module_internal.{js,wasm}`
 *    and `face_landmarker.task` (the same layout the upstream
 *    `@mediapipe/tasks-vision` package ships internally)
 *  - a partial AssetBase -> merged over the defaults, for overriding
 *    just one URL (e.g. a self-hosted model file)
 */
export function resolveAssetBase(assetBase?: string | Partial<AssetBase>): AssetBase {
  if (!assetBase) return DEFAULT_ASSET_BASE;
  if (typeof assetBase === "string") {
    const base = assetBase.replace(/\/+$/, "");
    return {
      visionBundleUrl: `${base}/vision_bundle.mjs`,
      wasmLoaderUrl: `${base}/wasm/vision_wasm_module_internal.js`,
      wasmBinaryUrl: `${base}/wasm/vision_wasm_module_internal.wasm`,
      modelUrl: `${base}/face_landmarker.task`,
    };
  }
  return { ...DEFAULT_ASSET_BASE, ...assetBase };
}

// ---- persisted performance profile -------------------------------------

/** Frame sizes the tuner steps between, largest (most precise) first. */
const TIERS = [
  { w: 640, h: 480 },
  { w: 480, h: 360 },
  { w: 320, h: 240 },
] as const;

interface PerfProfile {
  tier: number;
  /** "auto" = benchmark GPU vs CPU on next load; otherwise the winner. */
  delegate: "auto" | "GPU" | "CPU";
  emaMs: number;
}

function loadProfile(storageKey: string): PerfProfile {
  try {
    const raw = typeof window !== "undefined" ? window.localStorage.getItem(storageKey) : null;
    if (raw) {
      const p = JSON.parse(raw) as Partial<PerfProfile>;
      return {
        tier: Math.min(TIERS.length - 1, Math.max(0, p.tier ?? 0)),
        delegate: p.delegate === "GPU" || p.delegate === "CPU" ? p.delegate : "auto",
        emaMs: p.emaMs ?? 20,
      };
    }
  } catch {
    // Private mode / blocked storage: just start untuned.
  }
  return { tier: 0, delegate: "auto", emaMs: 20 };
}

function saveProfile(storageKey: string, profile: PerfProfile): void {
  try {
    if (typeof window !== "undefined") window.localStorage.setItem(storageKey, JSON.stringify(profile));
  } catch {
    // ignore
  }
}

// ---- frame pump tuning constants ---------------------------------------

/** Never send frames faster than this, even on a very fast GPU -- webcams
 * rarely deliver more than 30fps anyway. */
const MIN_INTERVAL_MS = 33;
const MAX_INTERVAL_MS = 250;
const RETUNE_EVERY = 30; // frames
const SLOW_MS = 45; // above this, step resolution down
const FAST_MS = 16; // below this, step resolution back up

async function grabFrame(video: HTMLVideoElement, w: number, h: number): Promise<ImageBitmap> {
  const useNative = video.videoWidth <= w;
  try {
    return useNative
      ? await createImageBitmap(video)
      : await createImageBitmap(video, { resizeWidth: w, resizeHeight: h, resizeQuality: "low" });
  } catch {
    // Older Safari: no resize options on createImageBitmap(video).
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    canvas.getContext("2d")?.drawImage(video, 0, 0, w, h);
    return createImageBitmap(canvas);
  }
}

export interface GazeWorkerClientOptions {
  assetBase?: string | Partial<AssetBase>;
  smoothing?: SmoothingOptions;
  /** localStorage key used to persist the tuned tier/delegate across
   * runs. Override if you run more than one tracker on the same origin. */
  storageKey?: string;
  /** When true, the worker also packs and posts per-frame face-mesh
   * landmarks (see WorkerOutboundMessage's "result" variant). Default
   * false. */
  landmarks?: boolean;
}

type Listener = (msg: WorkerOutboundMessage) => void;

/**
 * Owns one gaze worker instance and the frame pump feeding it. Framework
 * and app agnostic -- create one per `createGazeTracker()` call.
 */
export class GazeWorkerClient {
  private worker: Worker | null = null;
  private status: WorkerStatus = "loading";
  private initError: string | null = null;
  private calibration: CalibrationModel | null = null;
  private readonly listeners = new Set<Listener>();
  private readonly profile: PerfProfile;
  private readonly assetBase: AssetBase;
  private readonly smoothing: SmoothingOptions | undefined;
  private readonly storageKey: string;
  private readonly landmarks: boolean;

  constructor(options: GazeWorkerClientOptions = {}) {
    this.assetBase = resolveAssetBase(options.assetBase);
    this.smoothing = options.smoothing;
    this.storageKey = options.storageKey ?? "lookat-we:perf-profile";
    this.profile = loadProfile(this.storageKey);
    this.landmarks = options.landmarks ?? false;
  }

  private emit(msg: WorkerOutboundMessage): void {
    this.listeners.forEach((l) => l(msg));
  }

  /** Returns the worker, creating it (or retrying a failed init) on demand. */
  getWorker(): Worker {
    if (this.worker && this.status !== "error") return this.worker;
    this.worker?.terminate();

    const w = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
    this.worker = w;
    this.status = "loading";
    this.initError = null;
    const prof = this.profile;

    w.onmessage = (e: MessageEvent<WorkerOutboundMessage>) => {
      const msg = e.data;
      if (msg.type === "ready") {
        this.status = "ready";
        if (prof.delegate === "auto") {
          // Remember the benchmark winner so later runs skip the benchmark.
          prof.delegate = msg.delegate;
          saveProfile(this.storageKey, prof);
        }
        if (this.calibration) w.postMessage({ type: "setCalibration", calibration: this.calibration });
      } else if (msg.type === "error" && this.status === "loading") {
        this.status = "error";
        this.initError = msg.message;
      }
      this.emit(msg);
    };
    w.onerror = (event: ErrorEvent) => {
      this.status = "error";
      this.initError = event.message || "The vision worker failed to start.";
      this.emit({ type: "error", message: this.initError });
    };
    w.postMessage({
      type: "init",
      assetBase: this.assetBase,
      delegate: prof.delegate,
      smoothing: this.smoothing,
      landmarks: this.landmarks,
    });
    return w;
  }

  preload(): void {
    this.getWorker();
  }

  getStatus(): { status: WorkerStatus; error: string | null } {
    return { status: this.status, error: this.initError };
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Installs (or clears) the fitted calibration model in the worker. */
  setCalibration(model: CalibrationModel | null): void {
    this.calibration = model;
    if (this.worker && this.status === "ready") this.worker.postMessage({ type: "setCalibration", calibration: model });
  }

  resetSmoothing(): void {
    this.worker?.postMessage({ type: "reset" });
  }

  terminate(): void {
    this.worker?.terminate();
    this.worker = null;
    this.status = "loading";
  }

  /**
   * Starts streaming `video`'s frames to the worker, one in flight at a
   * time, self-tuning cadence and resolution. Returns a stop function.
   */
  startFramePump(video: HTMLVideoElement): () => void {
    const w = this.getWorker();
    const prof = this.profile;
    let stopped = false;
    let inFlight = false;
    let lastSentAt = 0;
    let framesSinceTune = 0;
    let handle: number | null = null;

    const unsubscribe = this.subscribe((msg) => {
      if (msg.type === "skipped" || msg.type === "error") {
        inFlight = false;
      } else if (msg.type === "result") {
        inFlight = false;
        prof.emaMs = 0.9 * prof.emaMs + 0.1 * msg.inferenceMs;
        if (++framesSinceTune >= RETUNE_EVERY) {
          framesSinceTune = 0;
          if (prof.emaMs > SLOW_MS && prof.tier < TIERS.length - 1) prof.tier++;
          else if (prof.emaMs < FAST_MS && prof.tier > 0) prof.tier--;
          // Still slow at the smallest frame size: the remembered
          // delegate may no longer be the right one (new browser,
          // driver, machine) -- re-benchmark on the next load.
          else if (prof.emaMs > SLOW_MS) prof.delegate = "auto";
          saveProfile(this.storageKey, prof);
        }
      }
    });

    // rAF rather than requestVideoFrameCallback: the latter stops firing
    // for videos that aren't being composited (e.g. display:none).
    const schedule = () => {
      if (stopped) return;
      handle = requestAnimationFrame(tick);
    };

    const tick = () => {
      if (stopped) return;
      const now = performance.now();
      const interval = Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, prof.emaMs * 1.15));
      if (!inFlight && this.status === "ready" && video.readyState >= 2 && now - lastSentAt >= interval) {
        inFlight = true;
        lastSentAt = now;
        const tier = TIERS[prof.tier]!;
        grabFrame(video, tier.w, tier.h)
          .then((bitmap) => {
            if (stopped) {
              bitmap.close();
              inFlight = false;
              return;
            }
            w.postMessage({ type: "frame", bitmap }, [bitmap]);
          })
          .catch(() => {
            inFlight = false;
          });
      }
      schedule();
    };
    schedule();

    return () => {
      stopped = true;
      unsubscribe();
      if (handle !== null) cancelAnimationFrame(handle);
    };
  }
}

/** Opens the webcam at the pipeline's preferred size. */
export function openWebcam(constraints?: MediaStreamConstraints): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia(
    constraints ?? {
      video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 }, facingMode: "user" },
      audio: false,
    },
  );
}

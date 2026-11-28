# lookat-we

In-browser horizontal gaze tracking (left / center / right) from a plain webcam, with no server, no video upload, and no framework dependency.

## Install

```sh
npm install lookat-we @mediapipe/tasks-vision
```

`@mediapipe/tasks-vision` is a peer dependency — you provide the version; `lookat-we` loads the actual MediaPipe runtime (JS + WASM + model) from a configurable URL at runtime, not from your bundle, so it stays out of your bundle size.

## Quickstart

```ts
import { createGazeTracker } from "lookat-we";

const tracker = createGazeTracker(); // uses a hidden <video> + getUserMedia()

tracker.on("gaze", ({ direction, x, confidence, t }) => {
  console.log(direction, x, confidence, t); // "left" | "center" | "right"
});

await tracker.start();

// Optional, but strongly recommended: a ~12 second dot-following step
// that fits a per-user model. Skip it to run with a rougher, self-
// calibrating fallback instead.
const model = await tracker.calibrate(undefined, (point, index, total, phase) => {
  // draw `point` ({ x, y } fractions of the viewport) on screen yourself
});

// tracker.stop() releases the camera and the worker when you're done.
```

See `examples/basic.html` for a full page with a webcam preview, a calibration dot, and a live L/C/R readout.

## API

### `createGazeTracker(options?)`

```ts
interface GazeTrackerOptions {
  video?: HTMLVideoElement;           // reuse an existing <video>; otherwise one is created
  assetBase?: string | Partial<AssetBase>; // where to load MediaPipe's JS/WASM/model from
  smoothing?: { minCutoff?: number; beta?: number; dCutoff?: number }; // One-Euro filter tuning
}
```

Returns a `GazeTracker`:

- `start(): Promise<void>` — loads the model, opens the webcam (unless you passed a `video` with its own stream already attached), starts the frame pump.
- `stop(): void` — stops the pump, releases the camera, terminates the worker.
- `calibrate(points?, onPoint?): Promise<CalibrationModel | null>` — runs the calibration dot sequence (`points` defaults to an 8-point sequence) and fits a per-user model. Call `onPoint(point, index, total, phase)` to draw the dot; `phase` is `"settle"` or `"capture"`. Returns `null` if too few usable frames were captured.
- `on("gaze", handler): () => void` — subscribes to classified samples; call the returned function to unsubscribe.
- `getStatus(): { status: "loading" | "ready" | "error"; error: string | null }`

Each `gaze` event is `{ direction: "left" | "center" | "right", x: number, confidence: number, t: number }`. `x` is the estimated horizontal gaze position, 0 = screen left edge, 1 = right edge.

### Lower-level pieces

Also exported, if you want to build your own pipeline instead of `createGazeTracker`: `fitCalibration`, `isCalibrationGood`, `classify`, `OneEuroFilter`, `resolveAssetBase`, `DEFAULT_CALIBRATION_TARGETS`, `runCalibrationSequence`, and the shared types (`GazeFeatures`, `CalibrationModel`, `AssetBase`, ...).

## How it works

1. A Web Worker (`worker.js`, loaded with `new URL("./worker.js", import.meta.url)` so any bundler places it correctly) runs [MediaPipe's Face Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker): 478 face landmarks, including the irises, plus eye-look / blink blendshapes — on whichever of GPU or CPU benchmarks faster on the current device.
2. Per frame, the worker derives three features: iris position between the eye corners (averaged over both eyes), the model's own eye-look blendshapes, and a head-yaw proxy from the nose offset.
3. Those features are mapped to a horizontal screen position — either by a per-user calibration model (ridge regression fit during `calibrate()`), or a self-calibrating fallback that stretches the observed range of the raw signal over a run.
4. A [One-Euro filter](https://cristal.univ-lille.fr/~casiez/1euro/) smooths that position (low jitter at rest, low lag when gaze actually moves).
5. The smoothed position is classified into Left / Center / Right with hysteresis around the 36% / 64% boundaries, so it doesn't flicker right at the edge.

The main thread only ever sends `ImageBitmap` frames to the worker and receives classified samples back — no pixel data is read back onto the main thread, and nothing is sent off-device.

## Limitations

- **Horizontal only (v0.1).** This tracks left / center / right; there is no vertical (up/down) gaze estimation. That may come later, but it isn't here.
- **Needs a face, reasonably lit, roughly facing the camera.** No face, a blink, or extreme head turn reports `eyesDetected: false` or drops the frame (no `gaze` event fires for it).
- **Calibration matters.** The uncalibrated fallback works, but accuracy and confidence are both meaningfully better after a ~12 second `calibrate()` run, and it's per-person (re-run it if someone else sits down, or the camera moves).
- **One face at a time**, and it assumes a single primary viewer in frame.
- **Not a medical device.** This is a general-purpose horizontal gaze estimator. It is not validated for, and must not be used for, clinical screening, diagnosis, or any medical decision-making.

## Credit

Extracted and generalized from the gaze-tracking pipeline originally built for the [LookAtMe](https://lookatme.online) project by [noppakron175](https://github.com/noppakron175), with the proprietary scoring, risk-assessment, and clinical-intake code left behind — this package is the reusable vision layer underneath it, not the screening tool itself.

## License

MIT — see [LICENSE](./LICENSE).

# lookat-we

[![CI](https://github.com/SuperHappycat/lookat-we/actions/workflows/ci.yml/badge.svg)](https://github.com/SuperHappycat/lookat-we/actions/workflows/ci.yml) [![npm](https://img.shields.io/npm/v/lookat-we)](https://www.npmjs.com/package/lookat-we)

Webcam gaze tracking in the browser. It tells you if someone is looking left, center or right. Everything runs in the tab, and the video never leaves the device.

**[Try the live demo](https://superhappycat.github.io/lookat-we/)** (needs a webcam)

Second demo: **[look to choose](https://superhappycat.github.io/lookat-we/look-to-choose/)**, a board where you pick phrases with your eyes (hold left or right; works with the keyboard too). Locally it's `/examples/look-to-choose/`.

![lookat-we demo](docs/demo.gif)

```sh
npm install lookat-we
```

```ts
import { createGazeTracker } from "lookat-we";

const tracker = createGazeTracker();

tracker.on("gaze", ({ direction, x, confidence, t }) => {
  console.log(direction, x, confidence, t); // "left" | "center" | "right"
});

await tracker.start();
await tracker.calibrate(); // optional, but I recommend it
// call tracker.stop() when you're done
```

Not a medical or diagnostic tool. It only guesses where on the screen someone is looking, left to right, and it is not validated for clinical use.

## Why I made this

I needed left/center/right gaze in the browser for my project LookAtMe. The main option was WebGazer, but it is GPL and not officially maintained anymore. So my coach noppakron175 and I pulled the tracker out of my project and put it under MIT.

## How it works

1. A Web Worker runs [MediaPipe Face Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker) on each frame. It gives 478 face points (the irises too) plus eye-look and blink scores. It tests GPU and CPU at start and uses the faster one.
2. Each frame becomes a few numbers: where the iris sits between the eye corners, the eye-look scores, and how much the head is turned.
3. Those numbers become a horizontal screen position. After `calibrate()` it uses a small ridge regression fit to you. Without calibration it stretches the range it has seen so far.
4. A [One-Euro filter](https://cristal.univ-lille.fr/~casiez/1euro/) ([Casiez, Roussel & Vogel, 2012](https://dl.acm.org/doi/10.1145/2207676.2208639)) smooths the position, so it stays steady when your eyes are still and doesn't lag when they move.
5. The position is split at 36% and 64% of the screen into left / center / right, with a little hysteresis so it doesn't flicker at the edge.

The main thread only sends frames to the worker and gets results back. No pixels come back, and nothing is uploaded.

## API

```ts
// createGazeTracker(options?: GazeTrackerOptions)
interface GazeTrackerOptions {
  video?: HTMLVideoElement;                // use your own <video>; otherwise one is created
  assetBase?: string | Partial<AssetBase>; // where to load MediaPipe from (see below)
  smoothing?: { minCutoff?: number; beta?: number; dCutoff?: number }; // defaults 0.5, 0.6, 1.0
  landmarks?: boolean;                     // also send face points (see below)
}
```

- `start()` loads the model, opens the webcam (unless your `video` already has a stream) and starts reading frames.
- `stop()` stops reading frames, releases the camera and ends the worker.
- `calibrate(points?, onPoint?)` shows a dot at 8 spots, about 1.7 seconds each, and fits a model for you. Pass `onPoint(point, index, total, phase)` to draw the dot yourself (`phase` is `"settle"` or `"capture"`). It returns `null` if it didn't get enough good frames. Then try again or keep going without it.
- `on("gaze", handler)` and `on("landmarks", handler)` subscribe to events. Each returns a function that unsubscribes.
- `getStatus()` returns `{ status: "loading" | "ready" | "error", error: string | null }`.

A `gaze` event is `{ direction, x, confidence, t }`. `x` goes from 0 (left edge of the screen) to 1 (right edge). `confidence` is 0.2 to 1.0, lower without calibration or near a blink. `t` is seconds on the worker's clock, not wall-clock time.

For smoothing: lower `minCutoff` is steadier but slower, and higher `beta` follows fast movement better but shakes more.

The lower-level pieces are exported too, if you want your own pipeline: `fitCalibration`, `isCalibrationGood`, `classify`, `OneEuroFilter`, `resolveAssetBase`, `runCalibrationSequence`, `DEFAULT_CALIBRATION_TARGETS`, `DEFAULT_CALIBRATION_TIMING` and the types.

## Face points (`landmarks`)

This is off by default. Turn it on and you get all 478 face points every frame, as a `Float32Array` of x, y pairs: `[x0, y0, x1, y1, ...]`, each value 0 to 1. The points are in camera coordinates, not mirrored, so flip x with `1 - x` for a mirror view. You get a new array every frame, so don't keep it after the callback.

The demo uses this to draw a face mesh instead of showing the video:

```js
const tracker = createGazeTracker({ video, landmarks: true });

tracker.on("landmarks", (points) => {
  canvas.width = canvas.clientWidth;
  canvas.height = canvas.clientHeight;
  ctx.fillStyle = "#A7C71D";
  for (let i = 0; i < points.length; i += 2) {
    ctx.fillRect((1 - points[i]) * canvas.width, points[i + 1] * canvas.height, 2, 2);
  }
});
```

## Hosting the MediaPipe files

By default the worker loads MediaPipe from its official CDN, so it works with no setup. For production I'd host the files yourself: copy `vision_bundle.mjs` and `wasm/vision_wasm_module_internal.{js,wasm}` from `node_modules/@mediapipe/tasks-vision` into a folder like `public/mediapipe/`, put a Face Landmarker model there as `face_landmarker.task`, and pass `assetBase: "/mediapipe"`. You can also pass a partial `AssetBase` to change just one URL, like the model.

## lookat-we and WebGazer.js

[WebGazer.js](https://webgazer.cs.brown.edu/) is the best-known gaze library for the browser, and it does more than this one.

| | lookat-we | WebGazer.js |
|---|---|---|
| Output | Left / center / right only | Full x, y gaze point |
| Calibration | A dot sequence you run, or none (lower confidence) | Calibrates itself from clicks and cursor movement |
| License | MIT | GPLv3 (LGPLv3 for companies valued under $1M) |
| Maintenance | New, I'm still working on it | Official maintenance has ended |

If you need the full x, y point, use WebGazer. If left/center/right is enough and you want MIT, this might fit.

## Limits

- Horizontal only for now. Up/down is next (v0.2).
- It needs one face in decent light, mostly facing the camera. If it can't see the eyes (no face, a blink, a big head turn), that frame gives no gaze event. Backlight makes it worse fast.
- I haven't tested it much with glasses. Reflections can hurt iris tracking.
- It works without calibration, but it's a lot better after `calibrate()`. Calibration is per person, so run it again if someone else sits down or the camera moves.

## Development

To try the demo, run `npx serve .` and open `/examples/basic.html`.

```sh
bun run test       # vitest
bun run build      # tsup
bun run typecheck  # tsc --noEmit
```

## License and credits

MIT, see [LICENSE](./LICENSE). Made by [Nate](https://github.com/SuperHappycat) and [noppakron175](https://github.com/noppakron175), extracted from my project LookAtMe.

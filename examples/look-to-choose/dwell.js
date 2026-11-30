/**
 * examples/look-to-choose/dwell.js
 * ================================
 * Dwell selection for the look-to-choose board, as a small pure state
 * machine with no DOM and no clock of its own: the caller feeds it
 * direction samples with timestamps (from gaze events, the keyboard or
 * a held pointer -- all three go through the exact same logic) and calls
 * tick() on every animation frame.
 *
 * Rules:
 *  - Looking at a side builds up dwell progress for that side; reaching
 *    `dwellMs` selects it.
 *  - Switching to the other side restarts the dwell there.
 *  - Returning to center (held for `centerHoldMs`) resets the dwell.
 *  - After a selection nothing can be selected until the eyes come back
 *    to center (held for `centerHoldMs`) -- no accidental double picks.
 *  - Gaps between samples (blinks: the tracker sends no gaze event for a
 *    blink frame) neither add progress nor reset it. Each step adds at
 *    most `maxStepMs`, and only a gap longer than `lostMs` (face gone)
 *    resets an in-progress dwell.
 *  - Optional "rest" action: while armed and rest is enabled, resting at
 *    center for `restMs` fires onRest (the board uses it for "More
 *    phrases" on Start and "back" deeper in). suspendRestUntilSide()
 *    pauses it until the next left/right sample or allowRest() -- the
 *    board uses that so someone simply resting their eyes can't be
 *    flipped between screens (see index.html).
 *
 * Types live in dwell.d.ts next to this file.
 */

const DEFAULTS = {
  dwellMs: 1500,
  restMs: 4500,
  centerHoldMs: 200,
  maxStepMs: 250,
  lostMs: 1200,
};

const DIRECTIONS = new Set(["left", "center", "right"]);

function invariant(condition, message) {
  if (!condition) throw new Error(`dwell: ${message}`);
}

function positiveNumber(value, name) {
  invariant(typeof value === "number" && Number.isFinite(value) && value > 0, `${name} must be a positive number, got ${value}`);
  return value;
}

export function createDwellSelector(options = {}) {
  const config = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS)) {
    if (options[key] !== undefined) config[key] = positiveNumber(options[key], key);
  }
  const onSelect = options.onSelect ?? (() => {});
  const onRest = options.onRest ?? (() => {});
  const onChange = options.onChange ?? (() => {});

  // side: the side currently being dwelt on, or null.
  // armed: false right after a selection, until a center return.
  let side = null;
  let dwellAccum = 0;
  let centerAccum = 0;
  let restAccum = 0;
  let armed = true;
  let restEnabled = false;
  let restSuspended = false;
  let lastSampleAt = null;
  let lastDirection = null;

  const restActive = () => restEnabled && !restSuspended && armed;

  function snapshot() {
    return {
      side,
      progress: side ? Math.min(1, dwellAccum / config.dwellMs) : 0,
      armed,
      restAvailable: restActive(),
      restProgress: restActive() ? Math.min(1, restAccum / config.restMs) : 0,
    };
  }

  function clearDwell() {
    side = null;
    dwellAccum = 0;
  }

  function sample(direction, nowMs) {
    invariant(DIRECTIONS.has(direction), `unknown direction ${direction}`);
    invariant(typeof nowMs === "number" && Number.isFinite(nowMs), "nowMs must be a finite number");

    // Time since the previous sample counts toward whatever was being
    // looked at, but never more than maxStepMs -- a blink gap (no
    // samples) must not fill the bar on its own.
    const step = lastSampleAt === null ? 0 : Math.max(0, Math.min(config.maxStepMs, nowMs - lastSampleAt));
    const continuing = lastDirection === direction;
    lastSampleAt = nowMs;
    lastDirection = direction;

    if (direction === "center") {
      centerAccum = continuing ? centerAccum + step : 0;
      if (centerAccum >= config.centerHoldMs) {
        clearDwell();
        if (!armed) {
          armed = true;
          restAccum = 0;
        } else if (restActive()) {
          restAccum += continuing ? step : 0;
          if (restAccum >= config.restMs) {
            restAccum = 0;
            onChange(snapshot());
            onRest();
            return;
          }
        }
      }
      onChange(snapshot());
      return;
    }

    // Any look at a side, even a glance too short to select, shows the
    // person is active rather than resting.
    restSuspended = false;
    centerAccum = 0;
    restAccum = 0;
    if (!armed) {
      onChange(snapshot());
      return;
    }
    if (side !== direction) {
      side = direction;
      dwellAccum = 0;
    } else {
      dwellAccum += step;
    }
    if (dwellAccum >= config.dwellMs) {
      const chosen = side;
      clearDwell();
      armed = false;
      onChange(snapshot());
      onSelect(chosen);
      return;
    }
    onChange(snapshot());
  }

  /** Call every frame: resets an in-progress dwell once samples have
   * stopped for longer than lostMs (face lost, camera stopped). */
  function tick(nowMs) {
    if (lastSampleAt === null || nowMs - lastSampleAt <= config.lostMs) return;
    lastDirection = null;
    centerAccum = 0;
    restAccum = 0;
    if (side !== null) {
      clearDwell();
      onChange(snapshot());
    }
  }

  /** Clears all progress. `requireCenter` disarms selection until the
   * next center return (used after the board changes under the user).
   * Leaves rest enabled/suspended as it was. */
  function reset({ requireCenter = false } = {}) {
    clearDwell();
    centerAccum = 0;
    restAccum = 0;
    lastSampleAt = null;
    lastDirection = null;
    armed = !requireCenter;
    onChange(snapshot());
  }

  function setDwellMs(ms) {
    config.dwellMs = positiveNumber(ms, "dwellMs");
  }

  function setRestMs(ms) {
    config.restMs = positiveNumber(ms, "restMs");
  }

  function setRestEnabled(enabled) {
    restEnabled = Boolean(enabled);
    restAccum = 0;
    onChange(snapshot());
  }

  function suspendRestUntilSide() {
    restSuspended = true;
    restAccum = 0;
    onChange(snapshot());
  }

  function allowRest() {
    if (!restSuspended) return;
    restSuspended = false;
    onChange(snapshot());
  }

  return { sample, tick, reset, setDwellMs, setRestMs, setRestEnabled, suspendRestUntilSide, allowRest, getState: snapshot };
}

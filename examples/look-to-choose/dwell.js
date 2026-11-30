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
 *  - Optional "back": while armed and `backEnabled`, resting at center
 *    for `backMs` fires onBack.
 *
 * Types live in dwell.d.ts next to this file.
 */

const DEFAULTS = {
  dwellMs: 1500,
  backMs: 4500,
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
  const onBack = options.onBack ?? (() => {});
  const onChange = options.onChange ?? (() => {});

  // side: the side currently being dwelt on, or null.
  // armed: false right after a selection, until a center return.
  let side = null;
  let dwellAccum = 0;
  let centerAccum = 0;
  let backAccum = 0;
  let armed = true;
  let backEnabled = false;
  let lastSampleAt = null;
  let lastDirection = null;

  function snapshot() {
    return {
      side,
      progress: side ? Math.min(1, dwellAccum / config.dwellMs) : 0,
      armed,
      backProgress: backEnabled && armed ? Math.min(1, backAccum / config.backMs) : 0,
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
          backAccum = 0;
        } else if (backEnabled) {
          backAccum += continuing ? step : 0;
          if (backAccum >= config.backMs) {
            backAccum = 0;
            onChange(snapshot());
            onBack();
            return;
          }
        }
      }
      onChange(snapshot());
      return;
    }

    centerAccum = 0;
    backAccum = 0;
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
    backAccum = 0;
    if (side !== null) {
      clearDwell();
      onChange(snapshot());
    }
  }

  /** Clears all progress. `requireCenter` disarms selection until the
   * next center return (used after the board changes under the user). */
  function reset({ requireCenter = false } = {}) {
    clearDwell();
    centerAccum = 0;
    backAccum = 0;
    lastSampleAt = null;
    lastDirection = null;
    armed = !requireCenter;
    onChange(snapshot());
  }

  function setDwellMs(ms) {
    config.dwellMs = positiveNumber(ms, "dwellMs");
  }

  function setBackMs(ms) {
    config.backMs = positiveNumber(ms, "backMs");
  }

  function setBackEnabled(enabled) {
    backEnabled = Boolean(enabled);
    backAccum = 0;
    onChange(snapshot());
  }

  return { sample, tick, reset, setDwellMs, setBackMs, setBackEnabled, getState: snapshot };
}

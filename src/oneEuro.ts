/**
 * src/oneEuro.ts
 * ==============
 * One-Euro filter (Casiez, Pietriga & Beaudouin-Lafon, 2012): low jitter
 * at rest, low lag when the tracked value actually moves. Used to smooth
 * the raw per-frame horizontal gaze estimate before it is classified into
 * Left / Center / Right.
 */

export interface OneEuroOptions {
  minCutoff?: number;
  beta?: number;
  dCutoff?: number;
}

export class OneEuroFilter {
  private minCutoff: number;
  private beta: number;
  private dCutoff: number;
  private x: number | null = null;
  private dx = 0;
  private t: number | null = null;

  constructor(options: OneEuroOptions = {}) {
    this.minCutoff = options.minCutoff ?? 1.2;
    this.beta = options.beta ?? 0.6;
    this.dCutoff = options.dCutoff ?? 1.0;
  }

  private static alpha(cutoff: number, dt: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  /**
   * Filters one sample. `tSec` is a timestamp in seconds and should be
   * (at least weakly) increasing across calls; the first call seeds the
   * filter with `value` and returns it unchanged.
   */
  filter(value: number, tSec: number): number {
    if (this.x === null || this.t === null) {
      this.x = value;
      this.t = tSec;
      return value;
    }
    const dt = Math.max(1e-3, tSec - this.t);
    this.t = tSec;
    const rawDx = (value - this.x) / dt;
    this.dx += OneEuroFilter.alpha(this.dCutoff, dt) * (rawDx - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += OneEuroFilter.alpha(cutoff, dt) * (value - this.x);
    return this.x;
  }

  /** Clears filter state (e.g. when starting a fresh tracking run). */
  reset(): void {
    this.x = null;
    this.dx = 0;
    this.t = null;
  }
}

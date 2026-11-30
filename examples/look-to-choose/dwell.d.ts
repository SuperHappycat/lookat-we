// Types for dwell.js (plain ESM so the demo runs with no build step).

export type BoardDirection = "left" | "center" | "right";
export type BoardSide = "left" | "right";

export interface DwellState {
  /** The side being dwelt on right now, or null. */
  side: BoardSide | null;
  /** 0..1 toward selecting `side`. */
  progress: number;
  /** False right after a selection, until the eyes return to center. */
  armed: boolean;
  /** True when resting at center would fire onRest (enabled, not suspended, armed). */
  restAvailable: boolean;
  /** 0..1 toward the rest action; 0 whenever it isn't available. */
  restProgress: number;
}

export interface DwellSelectorOptions {
  dwellMs?: number;
  restMs?: number;
  centerHoldMs?: number;
  maxStepMs?: number;
  lostMs?: number;
  onSelect?: (side: BoardSide) => void;
  onRest?: () => void;
  onChange?: (state: DwellState) => void;
}

export interface DwellSelector {
  sample(direction: BoardDirection, nowMs: number): void;
  tick(nowMs: number): void;
  reset(options?: { requireCenter?: boolean }): void;
  setDwellMs(ms: number): void;
  setRestMs(ms: number): void;
  setRestEnabled(enabled: boolean): void;
  /** Pauses the rest action until the next left/right sample or allowRest(). */
  suspendRestUntilSide(): void;
  allowRest(): void;
  getState(): DwellState;
}

export function createDwellSelector(options?: DwellSelectorOptions): DwellSelector;

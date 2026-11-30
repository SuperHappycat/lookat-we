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
  /** 0..1 toward "back"; always 0 unless back is enabled and armed. */
  backProgress: number;
}

export interface DwellSelectorOptions {
  dwellMs?: number;
  backMs?: number;
  centerHoldMs?: number;
  maxStepMs?: number;
  lostMs?: number;
  onSelect?: (side: BoardSide) => void;
  onBack?: () => void;
  onChange?: (state: DwellState) => void;
}

export interface DwellSelector {
  sample(direction: BoardDirection, nowMs: number): void;
  tick(nowMs: number): void;
  reset(options?: { requireCenter?: boolean }): void;
  setDwellMs(ms: number): void;
  setBackMs(ms: number): void;
  setBackEnabled(enabled: boolean): void;
  getState(): DwellState;
}

export function createDwellSelector(options?: DwellSelectorOptions): DwellSelector;

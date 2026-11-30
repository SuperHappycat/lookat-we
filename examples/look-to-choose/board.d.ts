// Types for board.js (plain ESM so the demo runs with no build step).

export interface BoardNode {
  id: string;
  label: string;
  /** Exactly two children (left, right) for a group; absent for a phrase. */
  children?: BoardNode[];
  /** Reached by resting at center instead of a side (only the root has one). */
  center?: BoardNode;
}

export interface BoardSettings {
  dwellMs: number;
  /** Node id -> custom label. Only labels that differ from the default. */
  labels: Record<string, string>;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const STORAGE_KEY: string;
export const DWELL_MIN_MS: number;
export const DWELL_MAX_MS: number;
export const DEFAULT_DWELL_MS: number;
export const MAX_LABEL_LENGTH: number;
/** Path step for a node's `center` child (0 = left, 1 = right). */
export const CENTER: 2;
export const DEFAULT_TREE: Readonly<BoardNode>;

export function listNodes(tree?: BoardNode): { node: BoardNode; depth: number }[];
export function applyLabels(tree: BoardNode, labels: Record<string, string>): BoardNode;
export function isLeaf(node: BoardNode): boolean;
export function phrasesUnder(node: BoardNode): string[];
export function nodeAtPath(tree: BoardNode, path: number[]): BoardNode;
export function defaultSettings(): BoardSettings;
export function parseSettings(raw: unknown, tree?: BoardNode): BoardSettings;
export function loadSettings(storage: StorageLike | null | undefined): BoardSettings;
export function saveSettings(storage: StorageLike | null | undefined, settings: BoardSettings): boolean;

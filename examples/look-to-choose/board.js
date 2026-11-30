/**
 * examples/look-to-choose/board.js
 * ================================
 * The phrase tree and the saved settings for the look-to-choose board.
 * No DOM: index.html renders it.
 *
 * Every group has exactly two children (one per side). The root may also
 * have a `center` child, reached by resting the eyes in the middle: that
 * keeps Yes / No on the Start screen as one-dwell answers while the rest
 * of the phrases sit one rest away under "More phrases".
 *
 * The tree's shape is fixed; the settings panel only renames nodes, so a
 * saved setting can never produce a tree the board can't show. A leaf's
 * label is the phrase that gets spoken.
 *
 * Types live in board.d.ts next to this file.
 */

export const STORAGE_KEY = "lookat-we:look-to-choose:v1";

export const DWELL_MIN_MS = 600;
export const DWELL_MAX_MS = 4000;
export const DEFAULT_DWELL_MS = 1500;
export const MAX_LABEL_LENGTH = 80;

/** Path step for a node's `center` child (0 = left, 1 = right). */
export const CENTER = 2;

export const DEFAULT_TREE = Object.freeze({
  id: "root",
  label: "Start",
  children: [
    { id: "yes", label: "Yes" },
    { id: "no", label: "No" },
  ],
  center: {
    id: "more",
    label: "More phrases",
    children: [
      {
        id: "needs",
        label: "Needs",
        children: [
          {
            id: "body",
            label: "Drink & bathroom",
            children: [
              { id: "thirsty", label: "I'm thirsty" },
              { id: "bathroom", label: "I need the bathroom" },
            ],
          },
          {
            id: "temperature",
            label: "Too hot / too cold",
            children: [
              { id: "hot", label: "I'm too hot" },
              { id: "cold", label: "I'm too cold" },
            ],
          },
        ],
      },
      {
        id: "feelings",
        label: "Feelings & people",
        children: [
          {
            id: "howifeel",
            label: "How I feel",
            children: [
              { id: "pain", label: "I'm in pain" },
              { id: "tired", label: "I'm tired" },
            ],
          },
          {
            id: "people",
            label: "People",
            children: [
              { id: "call", label: "Please call someone" },
              { id: "thanks", label: "Thank you" },
            ],
          },
        ],
      },
    ],
  },
});

function childrenOf(node) {
  return [...(node.children ?? []), ...(node.center ? [node.center] : [])];
}

/** Every node except the root, depth-first (left, right, then center),
 * with its depth (1 = on the Start screen or one rest away from it). */
export function listNodes(tree = DEFAULT_TREE) {
  const out = [];
  const walk = (node, depth) => {
    for (const child of childrenOf(node)) {
      out.push({ node: child, depth });
      walk(child, depth + 1);
    }
  };
  walk(tree, 1);
  return out;
}

/** A copy of `tree` with each node's label replaced by `labels[id]` when set. */
export function applyLabels(tree, labels) {
  const copy = (node) => ({
    id: node.id,
    label: labels[node.id] ?? node.label,
    ...(node.children ? { children: node.children.map(copy) } : {}),
    ...(node.center ? { center: copy(node.center) } : {}),
  });
  return copy(tree);
}

export function isLeaf(node) {
  return !node.children;
}

/** All phrases (leaf labels) under `node`, left to right, center last. */
export function phrasesUnder(node) {
  if (isLeaf(node)) return [node.label];
  return childrenOf(node).flatMap(phrasesUnder);
}

/** Follows a path of steps (0 = left, 1 = right, CENTER) from the root. */
export function nodeAtPath(tree, path) {
  let node = tree;
  for (const step of path) {
    const next = step === CENTER ? node.center : node.children?.[step];
    if (!next) throw new Error(`board: no child ${step} at path ${path.join("/")}`);
    node = next;
  }
  return node;
}

export function defaultSettings() {
  return { dwellMs: DEFAULT_DWELL_MS, labels: {} };
}

function cleanLabel(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/\s+/g, " ").trim();
  if (!trimmed) return null;
  return trimmed.slice(0, MAX_LABEL_LENGTH);
}

/**
 * Turns whatever was in storage (possibly nothing, possibly garbage or an
 * older shape) into valid settings. Unknown ids, non-strings, blank labels
 * and labels equal to the default are dropped; dwell is clamped.
 */
export function parseSettings(raw, tree = DEFAULT_TREE) {
  const settings = defaultSettings();
  if (typeof raw !== "string" || !raw) return settings;
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return settings;
  }
  if (!data || typeof data !== "object") return settings;

  if (typeof data.dwellMs === "number" && Number.isFinite(data.dwellMs)) {
    settings.dwellMs = Math.round(Math.min(DWELL_MAX_MS, Math.max(DWELL_MIN_MS, data.dwellMs)));
  }
  if (data.labels && typeof data.labels === "object") {
    for (const { node } of listNodes(tree)) {
      const label = cleanLabel(data.labels[node.id]);
      if (label && label !== node.label) settings.labels[node.id] = label;
    }
  }
  return settings;
}

/** localStorage read; returns defaults when storage is missing or blocked. */
export function loadSettings(storage) {
  try {
    return parseSettings(storage?.getItem(STORAGE_KEY) ?? null);
  } catch {
    return defaultSettings();
  }
}

/** localStorage write; returns false (and keeps going) when storage is blocked. */
export function saveSettings(storage, settings) {
  try {
    if (!storage) return false;
    storage.setItem(STORAGE_KEY, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}

import { describe, expect, it } from "vitest";
import { createDwellSelector, type BoardDirection, type BoardSide, type DwellState } from "../examples/look-to-choose/dwell.js";
import {
  DEFAULT_TREE,
  DWELL_MAX_MS,
  DWELL_MIN_MS,
  STORAGE_KEY,
  applyLabels,
  listNodes,
  loadSettings,
  nodeAtPath,
  parseSettings,
  phrasesUnder,
  saveSettings,
} from "../examples/look-to-choose/board.js";

// Feeds `direction` every `frameMs` from `from` up to and including `to`.
function feed(sel: ReturnType<typeof createDwellSelector>, direction: BoardDirection, from: number, to: number, frameMs = 33): number {
  let t = from;
  for (; t <= to; t += frameMs) sel.sample(direction, t);
  return t;
}

function setup(options: Parameters<typeof createDwellSelector>[0] = {}) {
  const picks: BoardSide[] = [];
  let backs = 0;
  let last: DwellState | null = null;
  const sel = createDwellSelector({
    dwellMs: 1000,
    ...options,
    onSelect: (side) => picks.push(side),
    onBack: () => void backs++,
    onChange: (s) => void (last = s),
  });
  return { sel, picks, backs: () => backs, last: () => last };
}

describe("dwell selector", () => {
  it("selects a side after holding it for the dwell time", () => {
    const { sel, picks } = setup();
    feed(sel, "left", 0, 960);
    expect(picks).toEqual([]);
    expect(sel.getState().side).toBe("left");
    expect(sel.getState().progress).toBeGreaterThan(0.9);
    feed(sel, "left", 990, 1100);
    expect(picks).toEqual(["left"]);
  });

  it("restarts the dwell when switching sides", () => {
    const { sel, picks } = setup();
    feed(sel, "left", 0, 800);
    feed(sel, "right", 833, 1600);
    expect(picks).toEqual([]);
    expect(sel.getState().side).toBe("right");
    feed(sel, "right", 1633, 1900);
    expect(picks).toEqual(["right"]);
  });

  it("resets when the eyes return to center", () => {
    const { sel, picks } = setup();
    feed(sel, "left", 0, 800);
    feed(sel, "center", 833, 1100);
    expect(sel.getState().side).toBeNull();
    expect(sel.getState().progress).toBe(0);
    feed(sel, "left", 1133, 1900);
    expect(picks).toEqual([]);
  });

  it("ignores a center flicker shorter than the hold", () => {
    const { sel, picks } = setup({ centerHoldMs: 200 });
    feed(sel, "left", 0, 500);
    sel.sample("center", 533);
    sel.sample("center", 566);
    feed(sel, "left", 599, 1100);
    expect(picks).toEqual(["left"]);
  });

  it("needs a return to center before the next selection", () => {
    const { sel, picks, last } = setup();
    feed(sel, "right", 0, 1100);
    expect(picks).toEqual(["right"]);
    feed(sel, "right", 1133, 4000);
    expect(picks).toEqual(["right"]);
    expect(last()?.armed).toBe(false);
    feed(sel, "center", 4033, 4300);
    expect(sel.getState().armed).toBe(true);
    feed(sel, "right", 4333, 5500);
    expect(picks).toEqual(["right", "right"]);
  });

  it("does not let a blink gap fill the bar, and does not reset it", () => {
    const { sel, picks } = setup({ maxStepMs: 100, lostMs: 1200 });
    feed(sel, "left", 0, 495);
    const before = sel.getState().progress;
    // 400 ms with no samples (blink), then one more sample.
    sel.tick(700);
    sel.sample("left", 900);
    const after = sel.getState().progress;
    expect(after - before).toBeCloseTo(0.1, 5); // capped at maxStepMs / dwellMs
    expect(picks).toEqual([]);
  });

  it("drops the dwell when samples stop for longer than lostMs", () => {
    const { sel } = setup({ lostMs: 500 });
    feed(sel, "left", 0, 600);
    sel.tick(1000);
    expect(sel.getState().side).toBe("left");
    sel.tick(1200);
    expect(sel.getState().side).toBeNull();
  });

  it("fires back after resting at center, only when enabled and armed", () => {
    const { sel, backs } = setup({ backMs: 2000 });
    feed(sel, "center", 0, 3000);
    expect(backs()).toBe(0);
    sel.setBackEnabled(true);
    feed(sel, "center", 3033, 4900);
    expect(backs()).toBe(0);
    expect(sel.getState().backProgress).toBeGreaterThan(0.8);
    feed(sel, "center", 4933, 5300);
    expect(backs()).toBe(1);
  });

  it("does not count the re-arm center as back progress", () => {
    const { sel, backs } = setup({ backMs: 2000 });
    sel.setBackEnabled(true);
    feed(sel, "left", 0, 1100);
    feed(sel, "center", 1133, 1400);
    expect(sel.getState().armed).toBe(true);
    expect(sel.getState().backProgress).toBeLessThan(0.15);
    expect(backs()).toBe(0);
  });

  it("reset({ requireCenter }) disarms until center", () => {
    const { sel, picks } = setup();
    sel.reset({ requireCenter: true });
    feed(sel, "left", 0, 2000);
    expect(picks).toEqual([]);
    feed(sel, "center", 2033, 2300);
    feed(sel, "left", 2333, 3500);
    expect(picks).toEqual(["left"]);
  });

  it("applies a new dwell time", () => {
    const { sel, picks } = setup();
    sel.setDwellMs(2000);
    feed(sel, "left", 0, 1500);
    expect(picks).toEqual([]);
    feed(sel, "left", 1533, 2100);
    expect(picks).toEqual(["left"]);
  });

  it("rejects bad input loudly", () => {
    const { sel } = setup();
    expect(() => sel.sample("up" as BoardDirection, 0)).toThrow(/unknown direction/);
    expect(() => sel.sample("left", Number.NaN)).toThrow(/finite/);
    expect(() => sel.setDwellMs(0)).toThrow(/positive/);
    expect(() => createDwellSelector({ dwellMs: -1 })).toThrow(/positive/);
  });
});

describe("board tree", () => {
  it("gives every group exactly two children", () => {
    for (const { node } of [{ node: DEFAULT_TREE }, ...listNodes()]) {
      if (node.children) expect(node.children).toHaveLength(2);
    }
  });

  it("keeps ids unique", () => {
    const ids = listNodes().map(({ node }) => node.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("has yes/no at the top and every practical phrase reachable", () => {
    expect(nodeAtPath(DEFAULT_TREE, [0, 0]).label).toBe("Yes");
    expect(nodeAtPath(DEFAULT_TREE, [0, 1]).label).toBe("No");
    const phrases = phrasesUnder(DEFAULT_TREE);
    for (const p of ["I'm thirsty", "I need the bathroom", "I'm too hot", "I'm too cold", "I'm in pain", "I'm tired", "Please call someone", "Thank you"]) {
      expect(phrases).toContain(p);
    }
    expect(Math.max(...listNodes().map((n) => n.depth))).toBeLessThanOrEqual(4);
  });

  it("throws on a path that leaves the tree", () => {
    expect(() => nodeAtPath(DEFAULT_TREE, [0, 0, 0])).toThrow(/no child/);
  });

  it("applies custom labels without mutating the default tree", () => {
    const tree = applyLabels(DEFAULT_TREE, { thirsty: "Water please" });
    expect(nodeAtPath(tree, [1, 0, 0, 0]).label).toBe("Water please");
    expect(nodeAtPath(DEFAULT_TREE, [1, 0, 0, 0]).label).toBe("I'm thirsty");
  });
});

describe("board settings", () => {
  it("falls back to defaults for missing or broken data", () => {
    for (const raw of [null, "", "not json", "42", "null", '{"dwellMs":"fast"}']) {
      expect(parseSettings(raw)).toEqual({ dwellMs: 1500, labels: {} });
    }
  });

  it("clamps dwell and keeps only valid, changed labels", () => {
    const s = parseSettings(
      JSON.stringify({
        dwellMs: 99999,
        labels: { thirsty: "  Water   please ", yes: "Yes", no: "", bogus: "x", pain: 7, cold: "a".repeat(200) },
      }),
    );
    expect(s.dwellMs).toBe(DWELL_MAX_MS);
    expect(s.labels).toEqual({ thirsty: "Water please", cold: "a".repeat(80) });
    expect(parseSettings('{"dwellMs":10}').dwellMs).toBe(DWELL_MIN_MS);
  });

  it("round-trips through storage and survives blocked storage", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    expect(saveSettings(storage, { dwellMs: 2000, labels: { yes: "Yeah" } })).toBe(true);
    expect(store.has(STORAGE_KEY)).toBe(true);
    expect(loadSettings(storage)).toEqual({ dwellMs: 2000, labels: { yes: "Yeah" } });

    const blocked = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(loadSettings(blocked)).toEqual({ dwellMs: 1500, labels: {} });
    expect(saveSettings(blocked, { dwellMs: 2000, labels: {} })).toBe(false);
    expect(loadSettings(null)).toEqual({ dwellMs: 1500, labels: {} });
  });
});

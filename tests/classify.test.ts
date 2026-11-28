import { describe, expect, it } from "vitest";
import { classify, HYSTERESIS, LEFT_BELOW, RIGHT_ABOVE } from "../src/core";

describe("classify", () => {
  it("classifies clearly left/center/right values with no hysteresis", () => {
    expect(classify(0.1)).toBe("Left");
    expect(classify(0.5)).toBe("Center");
    expect(classify(0.9)).toBe("Right");
  });

  it("applies the exact stateless thresholds", () => {
    expect(classify(LEFT_BELOW - 0.001)).toBe("Left");
    expect(classify(LEFT_BELOW + 0.001)).toBe("Center");
    expect(classify(RIGHT_ABOVE + 0.001)).toBe("Right");
    expect(classify(RIGHT_ABOVE - 0.001)).toBe("Center");
  });

  it("keeps a sticky band around the previous direction when given hysteresis", () => {
    const u = LEFT_BELOW - HYSTERESIS / 2;
    // Coming from Center, this value isn't quite far enough to flip to Left yet.
    expect(classify(u, "Center", HYSTERESIS)).toBe("Center");
    // But once already classified Left, the same value still reads Left.
    expect(classify(u, "Left", HYSTERESIS)).toBe("Left");
  });

  it("is symmetric on the right side", () => {
    const u = RIGHT_ABOVE + HYSTERESIS / 2;
    expect(classify(u, "Center", HYSTERESIS)).toBe("Center");
    expect(classify(u, "Right", HYSTERESIS)).toBe("Right");
  });
});

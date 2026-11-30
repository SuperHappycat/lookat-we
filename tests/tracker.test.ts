import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGazeTracker } from "../src/index";

// Just enough of the browser for createGazeTracker's start()/stop()
// lifecycle: a Worker that accepts messages, rAF, and getUserMedia
// handing out fake streams whose tracks record being stopped.

class FakeWorker {
  onmessage: unknown = null;
  onerror: unknown = null;
  postMessage(): void {}
  terminate(): void {}
}

interface FakeStream {
  id: number;
  stopped: boolean;
  getTracks(): { stop(): void }[];
}

function fakeStream(id: number): FakeStream {
  const s: FakeStream = {
    id,
    stopped: false,
    getTracks: () => [{ stop: () => void (s.stopped = true) }],
  };
  return s;
}

function fakeVideo(play: () => Promise<void> = () => Promise.resolve()) {
  return { srcObject: null as unknown, readyState: 0, play } as unknown as HTMLVideoElement;
}

let streams: FakeStream[];

beforeEach(() => {
  streams = [];
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: async () => {
        const s = fakeStream(streams.length + 1);
        streams.push(s);
        return s;
      },
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createGazeTracker start/stop", () => {
  it("opens a fresh webcam stream when restarted after stop()", async () => {
    const video = fakeVideo();
    const tracker = createGazeTracker({ video });

    await tracker.start();
    expect(video.srcObject).toBe(streams[0]);

    tracker.stop();
    expect(streams[0]!.stopped).toBe(true);
    expect(video.srcObject).toBeNull();

    await tracker.start();
    expect(streams).toHaveLength(2);
    expect(video.srcObject).toBe(streams[1]);
    tracker.stop();
  });

  it("releases the camera if the video refuses to play", async () => {
    const video = fakeVideo(() => Promise.reject(new Error("NotAllowedError")));
    const tracker = createGazeTracker({ video });

    await expect(tracker.start()).rejects.toThrow("NotAllowedError");
    expect(streams[0]!.stopped).toBe(true);
    expect(video.srcObject).toBeNull();
  });

  it("stop() ends an in-flight calibration instead of letting it run on", async () => {
    vi.useFakeTimers();
    try {
      const tracker = createGazeTracker({ video: fakeVideo() });
      await tracker.start();
      const onPoint = vi.fn();
      const result = tracker.calibrate(undefined, onPoint);
      tracker.stop();

      // One settle period is enough for the sequence to notice; a full
      // uninterrupted run would need every point's settle + capture.
      await vi.advanceTimersByTimeAsync(1000);
      await expect(result).resolves.toBeNull();
      expect(onPoint).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves a caller-supplied stream alone", async () => {
    const own = fakeStream(99);
    const video = fakeVideo();
    video.srcObject = own as unknown as MediaStream;
    const tracker = createGazeTracker({ video });

    await tracker.start();
    tracker.stop();
    expect(streams).toHaveLength(0);
    expect(own.stopped).toBe(false);
    expect(video.srcObject).toBe(own);
  });
});

import { describe, expect, it } from "vitest";
import { describeElement, loadedAhead, type ElementState } from "./stall-info";

const ranges = (r: [number, number][]) => ({ length: r.length, start: (i: number) => r[i][0], end: (i: number) => r[i][1] });
const base: ElementState = { readyState: 1, networkState: 2, currentTime: 1234.56, duration: 5400.2, seeking: true, paused: false, buffered: ranges([]), error: null };

describe("saying what a stalled video element is doing", () => {
  it("names its place, what is loaded, and its state", () => {
    expect(describeElement(base)).toBe("at 1234.6s of 5400s · loaded none · data: metadata · network: loading · seeking");
  });
  it("lists up to three loaded stretches, and an error", () => {
    const el = { ...base, seeking: false, paused: true, buffered: ranges([[0, 10], [1230, 1240], [2000, 2001], [3000, 3001]]), error: { code: 2 }, duration: NaN };
    expect(describeElement(el)).toBe("at 1234.6s of ? · loaded 0–10s, 1230–1240s, 2000–2001s · data: metadata · network: loading · paused · error 2");
  });
});

describe("how much is loaded past the place", () => {
  it("measures the loaded stretch the place is in, and is 0 when nothing is loaded there", () => {
    expect(loadedAhead({ currentTime: 100, buffered: ranges([[0, 10], [99.8, 130]]) })).toBeCloseTo(30);
    expect(loadedAhead({ currentTime: 100, buffered: ranges([[0, 10]]) })).toBe(0);
    expect(loadedAhead({ currentTime: 0, buffered: ranges([]) })).toBe(0);
  });
});

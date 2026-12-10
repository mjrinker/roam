import { describe, expect, it } from "vitest";
import { episodeQueue, firstToPlay } from "./queue";

const ep = (id: string, finished = false, positionSeconds = 0) => ({ id, finished, positionSeconds });

describe("what plays when an episode is chosen", () => {
  it("is that episode, then the unfinished ones after it in the list", () => {
    const list = [ep("a"), ep("b", true), ep("c"), ep("d", true), ep("e")];
    expect(episodeQueue(list, 0)).toEqual(["a", "c", "e"]);
    expect(episodeQueue(list, 1)).toEqual(["b", "c", "e"]); // a finished one chosen by hand plays again
    expect(episodeQueue(list, 4)).toEqual(["e"]);
    expect(episodeQueue(list, 9)).toEqual([]);
  });
  it("starts the podcast at one under way, else the first unfinished, else the first", () => {
    expect(firstToPlay([ep("a"), ep("b", false, 30), ep("c")])).toBe(1);
    expect(firstToPlay([ep("a", true), ep("b"), ep("c")])).toBe(1);
    expect(firstToPlay([ep("a", true), ep("b", true)])).toBe(0);
  });
});

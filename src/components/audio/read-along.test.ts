import { describe, expect, it } from "vitest";
import { pageForChapter, pageUrl, turnTo } from "./read-along";

describe("read along pages", () => {
  it("shows chapter N's page N, the first before any chapter, and the last past the last page", () => {
    expect(pageForChapter(0, 10)).toBe(0);
    expect(pageForChapter(4, 10)).toBe(4);
    expect(pageForChapter(-1, 10)).toBe(0);
    expect(pageForChapter(14, 10)).toBe(9);
    expect(pageForChapter(3, 0)).toBe(0);
  });
  it("moves the audio for a page with a chapter, and only shows a page past the chapters", () => {
    expect(turnTo(2, 5)).toBe("chapter");
    expect(turnTo(5, 5)).toBe("show");
    expect(turnTo(0, 0)).toBe("show");
  });
  it("addresses a page by its number, versioned by its file", () => {
    expect(pageUrl("t1", 3, "box id/1")).toBe("/api/titles/t1/pages/3?v=box%20id%2F1");
  });
});

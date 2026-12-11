import { describe, expect, it } from "vitest";
import { drivingLayout } from "./driving-mode";

describe("driving mode's buttons", () => {
  const book = { albumId: null, podcastId: null, chapters: [] as { title: string; startSeconds: number }[] };
  it("steps between songs for music, and for a plain list of audio files", () => {
    expect(drivingLayout({ ...book, albumId: "al" }, false)).toBe("songs");
    expect(drivingLayout({ ...book, albumId: "al" }, true)).toBe("songs");
    expect(drivingLayout(book, true)).toBe("songs");
  });
  it("jumps back and forward in time for books, episodes and anything played on its own", () => {
    expect(drivingLayout(book, false)).toBe("spoken");
    expect(drivingLayout({ ...book, podcastId: "p" }, true)).toBe("spoken");
    expect(drivingLayout({ ...book, chapters: [{ title: "One", startSeconds: 0 }] }, true)).toBe("spoken");
  });
});

import { describe, expect, it } from "vitest";
import { releaseDateFromFileName, releaseDateFromTag } from "./dates";

const iso = (d: Date | null) => d?.toISOString() ?? null;

describe("an episode's release date", () => {
  it("reads a tag's date, a date alone being noon UTC that day", () => {
    expect(iso(releaseDateFromTag("2024-03-05"))).toBe("2024-03-05T12:00:00.000Z");
    expect(iso(releaseDateFromTag("2024-03-05T09:30:00Z"))).toBe("2024-03-05T09:30:00.000Z");
    expect(iso(releaseDateFromTag("2024-03-05T09:30+0200"))).toBe("2024-03-05T07:30:00.000Z");
    expect(iso(releaseDateFromTag("2024-03-05 23:10:05"))).toBe("2024-03-05T23:10:05.000Z");
  });
  it("refuses a year alone, an impossible day, and anything else", () => {
    for (const text of ["2024", "2024-02-30", "2024-13-01", "March 5", "", null, "1700-01-01"]) expect(releaseDateFromTag(text), String(text)).toBeNull();
  });
  it("reads a date in a file name", () => {
    expect(iso(releaseDateFromFileName("2024-03-05 - Big Episode.mp3"))).toBe("2024-03-05T12:00:00.000Z");
    expect(releaseDateFromFileName("Episode 12.mp3")).toBeNull();
  });
});

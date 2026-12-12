import { describe, expect, it } from "vitest";
import { EXTRA_CATEGORIES, EXTRA_LABELS, extraCategoryOfFile, extraCategoryOfFolder, extraDisplayName, parseExtraFileName } from "./categories";
import { isExtraFile } from "@/lib/scan/conventions";

describe("Plex extras naming", () => {
  it("reads the type from a file's suffix, every type Plex defines", () => {
    const cases: [string, string | null][] = [
      ["Teaser-trailer.mp4", "trailers"],
      ["Making Of-behindthescenes.mkv", "behindthescenes"],
      ["Cut Scene-deleted.mp4", "deleted"],
      ["The Look-featurette.mov", "featurettes"],
      ["Director Talk-interview.mp4", "interviews"],
      ["Opening-scene.mp4", "scenes"],
      ["Little Film-short.mp4", "shorts"],
      ["Misc-other.mp4", "other"],
      ["TEASER-TRAILER.MP4", "trailers"],
      ["Movie (2020).mp4", null],
      ["Movie (2020) - trailer.mp4", null], // Plex wants the hyphen right against the type
      ["trailer.mp4", null],
    ];
    for (const [name, category] of cases) expect(extraCategoryOfFile(name), name).toBe(category);
  });
  it("agrees with the scanner about what is an extra file", () => {
    for (const name of ["Teaser-trailer.mp4", "Movie.mp4", "A-short.mkv", "x-trailers.mp4"]) expect(extraCategoryOfFile(name) !== null, name).toBe(isExtraFile(name));
  });
  it("reads the type from a subfolder's name, ignoring case and spacing", () => {
    const cases: [string, string | null][] = [
      ["Trailers", "trailers"],
      ["Behind The Scenes", "behindthescenes"],
      ["behind the scenes", "behindthescenes"],
      ["Deleted Scenes", "deleted"],
      ["Featurettes", "featurettes"],
      ["Interviews", "interviews"],
      ["Scenes", "scenes"],
      ["Shorts", "shorts"],
      ["Other", "other"],
      ["Season 01", null],
      ["Subs", null],
    ];
    for (const [name, category] of cases) expect(extraCategoryOfFolder(name), name).toBe(category);
  });
  it("names an extra from its file name without the suffix and extension", () => {
    expect(extraDisplayName("Official Teaser-trailer.mp4")).toBe("Official Teaser");
    expect(extraDisplayName("Making_of the film.mkv")).toBe("Making of the film");
    expect(extraDisplayName("-trailer.mp4")).toBe("-trailer.mp4"); // nothing left: keep the file name
  });
  it("is still an extra with a part marker, a resolution or a set-aside tag after the type", () => {
    const cases: [string, string | null][] = [
      ["Making Of-featurette - pt1.mp4", "featurettes"],
      ["Making Of-featurette-part2.mp4", "featurettes"],
      ["Making Of-featurette cd3.mp4", "featurettes"],
      ["Teaser-trailer - 240p.mov", "trailers"],
      ["Trailer 1-trailer.old.mov", "trailers"],
      ["Trailer 2-trailer.old - 240p.mov", "trailers"],
      ["Gag Reel-other {edition-Extended}.mp4", "other"],
      ["Spider-Short 2.mp4", null], // a word after the type that isn't a marker: an ordinary name
      ["Short-Term 12 (2013).mp4", null],
      ["Movie (2020) - pt1.mp4", null],
      ["Movie (2020) - 1080p - pt2.mp4", null],
    ];
    for (const [name, category] of cases) {
      expect(extraCategoryOfFile(name), name).toBe(category);
      expect(isExtraFile(name), name).toBe(category !== null);
    }
  });
  it("reads a split extra's part number and the name its parts share", () => {
    expect(parseExtraFileName("Making Of-featurette - pt2.mp4")).toEqual({ category: "featurettes", name: "Making Of", part: 2, retired: false });
    expect(parseExtraFileName("Making Of - pt2-featurette.mp4")).toEqual({ category: "featurettes", name: "Making Of", part: 2, retired: false });
    expect(parseExtraFileName("Making Of - Part 3.mp4")).toEqual({ category: null, name: "Making Of", part: 3, retired: false }); // in a "Featurettes" folder
    // An original set aside beside its replacement, in an extras folder (no type suffix to carry the "old").
    expect(parseExtraFileName("Making Onward.old.mp4")).toEqual({ category: null, name: "Making Onward", part: null, retired: true });
    expect(parseExtraFileName("Making Of.mp4")).toEqual({ category: null, name: "Making Of", part: null, retired: false });
    expect(parseExtraFileName("Part 2.mp4")).toEqual({ category: null, name: "Part 2", part: null, retired: false }); // nothing but a marker: that is its name
    expect(parseExtraFileName("Teaser-trailer - 240p.mov")).toMatchObject({ name: "Teaser (240p)", part: null });
    expect(parseExtraFileName("Trailer 1-trailer.old.mov")).toMatchObject({ category: "trailers", name: "Trailer 1", retired: true });
  });
  it("has a heading for every type", () => {
    expect(EXTRA_CATEGORIES.every((c) => EXTRA_LABELS[c])).toBe(true);
  });
});

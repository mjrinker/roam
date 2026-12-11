import { describe, expect, it } from "vitest";
import { episodeNameFromFile, placeEpisode } from "./placement";

describe("which podcast an episode belongs to", () => {
  it("is the top folder it sits in, however deep", () => {
    expect(placeEpisode("Hardcore History", null)).toEqual({ key: "Hardcore History", name: "Hardcore History", sortKey: "hardcore history" });
    expect(placeEpisode("Hardcore History/2023", "Something Else").key).toBe("Hardcore History");
    expect(placeEpisode("The_Daily", null)).toMatchObject({ name: "The Daily", sortKey: "daily" });
  });
  it("is the podcast its tags name for a file loose in the top folder, else Other episodes, listed last", () => {
    expect(placeEpisode("", "  Radiolab ")).toEqual({ key: "album:radiolab", name: "Radiolab", sortKey: "radiolab" });
    expect(placeEpisode("", "RADIOLAB").key).toBe("album:radiolab");
    expect(placeEpisode(null, null)).toMatchObject({ key: "loose", name: "Other episodes" });
  });
});

describe("an episode's name from its file", () => {
  it("drops the extension and a leading date, and keeps the episode number", () => {
    expect(episodeNameFromFile("2010-07-04 - 43 - Wrath of the Khans I.mp3")).toBe("43 - Wrath of the Khans I");
    expect(episodeNameFromFile("05.03.2024 Supernova in the East.m4a")).toBe("Supernova in the East");
    expect(episodeNameFromFile("2024_03_05_Show.mp3")).toBe("Show");
    expect(episodeNameFromFile("43 - Wrath of the Khans I.mp3")).toBe("43 - Wrath of the Khans I");
    expect(episodeNameFromFile("2024-03-05.mp3")).toBe("2024-03-05"); // nothing but a date: the date it is
  });
});

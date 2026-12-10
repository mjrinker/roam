import { describe, expect, it } from "vitest";
import { placeEpisode } from "./placement";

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

import { describe, expect, it } from "vitest";
import { appleEpisodes, nameFit, nameWords, pickMatch, searchApplePodcasts, withAppleEpisodes, type AppleResult } from "./apple";

const r = (appleId: number, name: string): AppleResult => ({ appleId, name, author: null, feedUrl: null, artworkUrl: null, websiteUrl: null });

describe("matching a podcast folder to the directory", () => {
  it("compares names by their words", () => {
    expect(nameWords("The Daily")).toEqual(["daily"]);
    expect(nameWords("Dan Carlin's Hardcore History")).toEqual(["dan", "carlin", "hardcore", "history"]);
    expect(nameWords("Science & Café Podcast")).toEqual(["science", "and", "cafe"]);
  });
  it("takes the same name first, else one with all its words and a few more, else nothing", () => {
    expect(nameFit("The Daily", "Daily")).toBe(2);
    expect(nameFit("Hardcore History", "Dan Carlin's Hardcore History")).toBe(1);
    expect(nameFit("History", "Hardcore History Addendum Extra Bonus Stuff Here")).toBe(0);
    expect(nameFit("Hardcore History", "History Extra")).toBe(0);
    expect(pickMatch("Radiolab", [r(1, "Radiolab for Kids"), r(2, "Radiolab"), r(3, "Radiolab")])?.appleId).toBe(2);
    expect(pickMatch("Hardcore History", [r(1, "Something Else"), r(2, "Dan Carlin's Hardcore History")])?.appleId).toBe(2);
    expect(pickMatch("My Family Recordings", [r(1, "Family Matters"), r(2, "Recordings")])).toBeNull();
  });
  it("asks the directory by name only, and reads what it answers", async () => {
    let asked = "";
    const fake = async (url: string) => {
      asked = url;
      return new Response(JSON.stringify({ results: [{ collectionId: 7, collectionName: "Radiolab", artistName: "WNYC", feedUrl: "https://feeds.example/radiolab", artworkUrl600: "https://img.example/600.jpg", collectionViewUrl: "https://podcasts.apple.com/x" }, { collectionName: "no id" }] }));
    };
    expect(await searchApplePodcasts("Radiolab", fake)).toEqual([{ appleId: 7, name: "Radiolab", author: "WNYC", feedUrl: "https://feeds.example/radiolab", artworkUrl: "https://img.example/600.jpg", websiteUrl: "https://podcasts.apple.com/x" }]);
    expect(asked).toBe("https://itunes.apple.com/search?media=podcast&entity=podcast&limit=10&term=Radiolab");
    await expect(searchApplePodcasts("x", async () => new Response("", { status: 503 }))).rejects.toThrow("HTTP 503");
  });
});

describe("a podcast's episodes from the directory", () => {
  it("reads each episode's title, date, audio and length, skipping the podcast itself", async () => {
    let asked = "";
    const fake = async (url: string) => {
      asked = url;
      return new Response(JSON.stringify({ results: [
        { wrapperType: "track", kind: "podcast", collectionName: "Show" },
        { wrapperType: "podcastEpisode", trackId: 9, trackName: "Old One", releaseDate: "2015-01-02T08:00:00Z", episodeUrl: "https://cdn.example/old.mp3", trackTimeMillis: 3_600_000, description: "<p>Words</p>" },
        { wrapperType: "podcastEpisode", trackName: "" },
      ] }));
    };
    const eps = await appleEpisodes(42, fake);
    expect(asked).toBe("https://itunes.apple.com/lookup?id=42&media=podcast&entity=podcastEpisode&limit=200");
    expect(eps).toHaveLength(1);
    expect(eps[0]).toMatchObject({ title: "Old One", audioUrl: "https://cdn.example/old.mp3", durationSeconds: 3600, description: "Words" });
    expect(eps[0].publishedAt?.toISOString()).toBe("2015-01-02T08:00:00.000Z");
    await expect(appleEpisodes(1, async () => new Response("", { status: 500 }))).rejects.toThrow("HTTP 500");
  });
  it("adds only episodes the feed doesn't list", () => {
    const ep = (title: string, audioUrl: string | null = null) => ({ guid: title, title, description: null, publishedAt: null, audioUrl, audioType: null, sizeBytes: null, durationSeconds: null, imageUrl: null });
    const merged = withAppleEpisodes([ep("New One", "https://a/new.mp3")], [ep("new one"), ep("Renamed", "https://a/new.mp3"), ep("Old One")]);
    expect(merged.map((e) => e.title)).toEqual(["New One", "Old One"]);
  });
});

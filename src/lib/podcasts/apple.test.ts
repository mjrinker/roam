import { describe, expect, it } from "vitest";
import { nameFit, nameWords, pickMatch, searchApplePodcasts, type AppleResult } from "./apple";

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

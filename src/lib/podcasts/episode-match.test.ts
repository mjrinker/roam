import { describe, expect, it } from "vitest";
import { matchFeedItems } from "./episode-match";
import type { FeedEpisode } from "./feed";

const item = (title: string, audioUrl: string | null = null): FeedEpisode => ({ guid: title, title, description: null, publishedAt: null, audioUrl, audioType: null, sizeBytes: null, durationSeconds: null, imageUrl: null });

describe("which feed item an episode file is", () => {
  it("matches by the name, then the tags' title, then the audio file name, each item once", () => {
    const items = [item("Supernova in the East I", "https://cdn.example/dchha62.mp3"), item("Wrath of the Khans", "https://cdn.example/wrath%20of%20khans.mp3"), item("Show Me the Way Home"), item("Q&A")];
    const episodes = [
      { id: "a", name: "Supernova In The East I", fileName: "whatever.mp3" },
      { id: "b", name: "dchha62", fileName: "dchha62.mp3" }, // same file as a's item, which a already has
      { id: "c", name: "Episode 3", fileName: "Wrath of Khans.mp3" },
      { id: "f", name: "ep9", tagTitle: "Q & A", fileName: "ep9.mp3" }, // by the tags' title
      { id: "d", name: "2024-03-05 - Show Me The Way Home", fileName: "x.mp3" },
      { id: "e", name: "Bonus Q&A", fileName: null }, // "q and a" is too short to find inside another name
    ];
    const m = matchFeedItems(episodes, items);
    expect([...m].map(([id, { item, via }]) => [id, item.title, via]).sort()).toEqual([
      ["a", "Supernova in the East I", "name"],
      ["c", "Wrath of the Khans", "file"],
      ["d", "Show Me the Way Home", "name"],
      ["f", "Q&A", "tag"],
    ]);
  });
});

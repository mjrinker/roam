/** Following podcasts by their feed: episodes that play from the publisher, kept in step, never touched by the storage's steps. */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { and, asc, eq } from "drizzle-orm";

const h = vi.hoisted(() => ({ testDb: null as unknown as { db: import("@/lib/playlists/test-db").TestDb } }));
vi.mock("@/lib/db/client", async () => {
  const { createTestDb } = await import("@/lib/playlists/test-db");
  h.testDb = await createTestDb();
  return { db: h.testDb.db };
});
vi.mock("@/lib/storage/server-storage", () => ({ createStorageForServer: () => ({ getStreamingUrl: async () => { throw new Error("a feed episode must never ask the storage"); } }) }));

import { libraries, mediaFiles, podcasts, titles } from "@/lib/db/schema";
import { makeAccount, makeLibrary, makeServer, type TestDb } from "@/lib/playlists/test-db";
import { buildAudiobookManifest } from "@/lib/player/audiobook-manifest";
import type { FeedEpisode, ParsedFeed } from "./feed";
import { addFeed, FEED_POLL_MS, FeedError, lengthOf, refreshFeeds, removeFeed } from "./feeds";
import { organizePodcastLibrary } from "./organize";

let db: TestDb;
beforeAll(() => {
  db = h.testDb.db;
});

let n = 0;
async function library() {
  const owner = await makeAccount(db, `o${++n}`);
  const server = await makeServer(db, owner.accountId);
  const lib = await makeLibrary(db, server.id, "podcasts");
  await db.update(libraries).set({ ratingAges: { ANY: 13 } }).where(eq(libraries.id, lib.id));
  return { lib, owner, server };
}
const item = (guid: string, title: string, over: Partial<FeedEpisode> = {}): FeedEpisode => ({ guid, title, description: `About ${title}.`, publishedAt: new Date("2024-01-01T12:00:00Z"), audioUrl: `https://cdn.example/${guid}.mp3`, audioType: "audio/mpeg", sizeBytes: null, durationSeconds: 1800, imageUrl: null, ...over });
const feedOf = (episodes: FeedEpisode[], title = "The Show"): ParsedFeed => ({ title, author: "Host", description: "A show.", imageUrl: "https://img.example/show.jpg", websiteUrl: "https://show.example", episodes });
const reader = (feed: ParsedFeed | null, finalUrl = "https://feeds.example/show.xml") => async () => ({ feed, finalUrl });
const episodesOf = (podcastId: string) => db.select().from(titles).where(eq(titles.podcastId, podcastId)).orderBy(asc(titles.name));

describe("following a podcast by its feed", () => {
  it("adds the podcast and its playable episodes, with the library's rating and the feed's dates, playing from the publisher", async () => {
    const { lib } = await library();
    const { podcastId, episodes } = await addFeed(lib.id, " https://feeds.example/show.xml ", reader(feedOf([item("a", "Alpha"), item("b", "Bravo", { durationSeconds: null, sizeBytes: 16_000_000 }), item("c", "No audio", { audioUrl: null }), item("d", "No length", { durationSeconds: null })])));
    expect(episodes).toBe(2);
    const [p] = await db.select().from(podcasts).where(eq(podcasts.id, podcastId));
    expect(p).toMatchObject({ source: "feed", sourceKey: "https://feeds.example/show.xml", name: "The Show", author: "Host", artworkSource: "feed", matchStatus: "unmatched" });
    const eps = await episodesOf(podcastId);
    expect(eps.map((e) => [e.name, e.kind, e.releasedAtSource, e.ratingAges, e.boxFolderId.startsWith("feed:"), e.tagsAttemptedAt !== null])).toEqual([
      ["Alpha", "audiobook", "feed", { ANY: 13 }, true, true],
      ["Bravo", "audiobook", "feed", { ANY: 13 }, true, true],
    ]);
    const [file] = await db.select().from(mediaFiles).where(and(eq(mediaFiles.ownerKind, "title"), eq(mediaFiles.ownerId, eps[1].id)));
    expect([file.remoteUrl, file.boxFileId.startsWith("rss:"), file.durationSeconds, file.probeStatus]).toEqual(["https://cdn.example/b.mp3", true, 1000, "ok"]); // 16 MB at 128 kbps

    const m = await buildAudiobookManifest(eps[0].id, (await makeAccount(db, `v${++n}`)).viewer.id, lib.serverId);
    expect(m.ok && [m.value.urls[0].url, m.value.seriesName, m.value.podcastId, m.value.coverUrl]).toEqual(["https://cdn.example/a.mp3", "The Show", podcastId, "https://img.example/show.jpg"]);
  });

  it("refuses an address that isn't a feed, with words an admin can act on", async () => {
    const { lib } = await library();
    await expect(addFeed(lib.id, "https://example.com", reader(null))).rejects.toBeInstanceOf(FeedError);
    await expect(addFeed(lib.id, "https://example.com", async () => { throw new Error("HTTP 404"); })).rejects.toThrow("Couldn't read that feed (HTTP 404).");
  });

  it("reads a feed again when due: changed episodes updated, new ones added, ones that dropped off kept", async () => {
    const { lib } = await library();
    let clock = new Date("2025-01-01T00:00:00Z");
    const { podcastId } = await addFeed(lib.id, "https://feeds.example/show.xml", reader(feedOf([item("a", "Alpha"), item("b", "Bravo")])));
    await db.update(podcasts).set({ fetchedAt: clock }).where(eq(podcasts.id, podcastId));
    let feed = feedOf([item("a", "Alpha (remastered)"), item("c", "Charlie")]);
    const deps = { now: () => clock, readFeed: async () => ({ feed, finalUrl: "x" }) };
    await refreshFeeds(lib.id, Infinity, [], deps);
    expect((await episodesOf(podcastId)).map((e) => e.name)).toEqual(["Alpha", "Bravo"]); // not due yet
    clock = new Date(clock.getTime() + FEED_POLL_MS + 1000);
    await refreshFeeds(lib.id, Infinity, [], deps);
    expect((await episodesOf(podcastId)).map((e) => e.name)).toEqual(["Alpha (remastered)", "Bravo", "Charlie"]);
    const errors: string[] = [];
    feed = null as unknown as ParsedFeed;
    clock = new Date(clock.getTime() + FEED_POLL_MS + 1000);
    await refreshFeeds(lib.id, Infinity, errors, deps);
    expect(errors).toEqual(["podcast feed The Show: not a podcast feed any more"]);
    expect((await db.select().from(podcasts).where(eq(podcasts.id, podcastId)))[0].fetchError).toBe("not a podcast feed any more");
  });

  it("is never regrouped by the folder pass, and goes with all its episodes when unfollowed", async () => {
    const { lib } = await library();
    const { podcastId } = await addFeed(lib.id, "https://feeds.example/show.xml", reader(feedOf([item("a", "Alpha")])));
    await organizePodcastLibrary(lib.id);
    expect((await episodesOf(podcastId)).map((e) => e.podcastId)).toEqual([podcastId]);
    expect((await db.select().from(podcasts).where(eq(podcasts.libraryId, lib.id))).map((p) => p.source)).toEqual(["feed"]);
    const ids = (await episodesOf(podcastId)).map((e) => e.id);
    expect(await removeFeed(podcastId)).toBe(true);
    expect(await db.select().from(podcasts).where(eq(podcasts.id, podcastId))).toEqual([]);
    expect(await db.select().from(titles).where(eq(titles.id, ids[0]))).toEqual([]);
    expect(await db.select().from(mediaFiles).where(eq(mediaFiles.ownerId, ids[0]))).toEqual([]);
  });

  it("works out a length from the size when the feed gives none", () => {
    expect([lengthOf({ durationSeconds: 60, sizeBytes: 1 }), lengthOf({ durationSeconds: null, sizeBytes: 1_600_000 }), lengthOf({ durationSeconds: null, sizeBytes: null })]).toEqual([60, 100, null]);
  });
});

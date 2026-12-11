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

import { libraries, mediaFiles, podcasts, titles, viewerPodcastPrefs, watchState } from "@/lib/db/schema";
import { makeAccount, makeLibrary, makeServer, type TestDb } from "@/lib/playlists/test-db";
import { buildAudiobookManifest } from "@/lib/player/audiobook-manifest";
import type { FeedEpisode, ParsedFeed } from "./feed";
import { absorbFeedPodcast, addFeed, FEED_POLL_MS, FeedError, lengthOf, refreshFeeds, removeFeed } from "./feeds";
import { applyFeedToFolderPodcast } from "./merge";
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

describe("a feed for a show the library has as a folder", () => {
  async function folderShow(libraryId: string, over: Partial<typeof podcasts.$inferInsert> = {}) {
    const [p] = await db.insert(podcasts).values({ libraryId, source: "folder", sourceKey: "Hardcore History", name: "Hardcore History", sortKey: "hardcore history", ...over }).returning();
    return p;
  }
  async function fileEpisode(libraryId: string, podcastId: string, fileName: string) {
    const [t] = await db.insert(titles).values({ libraryId, kind: "audiobook", name: fileName.replace(/\.mp3$/, ""), boxFolderId: `file:f${++n}`, podcastId, folderPath: "Hardcore History", nameSource: "filename" }).returning();
    await db.insert(mediaFiles).values({ ownerKind: "title", ownerId: t.id, partIndex: 0, boxFileId: `f${n}`, filename: fileName });
    return t.id;
  }

  it("joins the folder's podcast: the files stay, the feed fills in what they don't have, and nothing is listed twice", async () => {
    const { lib } = await library();
    const show = await folderShow(lib.id);
    await fileEpisode(lib.id, show.id, "43 - Wrath of the Khans I.mp3");
    await fileEpisode(lib.id, show.id, "70 - Recent One.mp3");
    const feed = feedOf([item("r", "70 - Recent One"), item("n", "71 - New One")], "Dan Carlin's Hardcore History");
    const added = await addFeed(lib.id, "https://feeds.example/hh.xml", reader(feed, "https://feeds.example/hh.xml"));
    expect(added).toEqual({ podcastId: show.id, episodes: 3, joined: "Hardcore History" });
    expect(await db.select({ id: podcasts.id }).from(podcasts).where(eq(podcasts.libraryId, lib.id))).toHaveLength(1);
    const eps = await episodesOf(show.id);
    expect(eps.map((e) => [e.name, e.boxFolderId.split(":")[0]])).toEqual([["43 - Wrath of the Khans I", "file"], ["70 - Recent One", "file"], ["71 - New One", "feed"]]);
    const [p] = await db.select().from(podcasts).where(eq(podcasts.id, show.id));
    expect([p.followsFeed, p.feedUrl, p.source]).toEqual([true, "https://feeds.example/hh.xml", "folder"]);
  });

  it("drops a feed episode for its file when the file arrives, moving each place in it over", async () => {
    const { lib, owner } = await library();
    const show = await folderShow(lib.id, { followsFeed: true });
    const feed = feedOf([item("n", "71 - New One")]);
    await applyFeedToFolderPodcast({ id: show.id, libraryId: lib.id, followsFeed: true }, feed);
    const [stream] = await episodesOf(show.id);
    await db.insert(watchState).values({ viewerId: owner.viewer.id, ownerKind: "title", ownerId: stream.id, positionSeconds: 600 });
    const file = await fileEpisode(lib.id, show.id, "2024-01-01 - 71 - New One.mp3");
    await db.update(titles).set({ name: "71 - New One" }).where(eq(titles.id, file));
    await applyFeedToFolderPodcast({ id: show.id, libraryId: lib.id, followsFeed: true }, feed);
    expect((await episodesOf(show.id)).map((e) => e.id)).toEqual([file]);
    const [place] = await db.select().from(watchState).where(eq(watchState.viewerId, owner.viewer.id));
    expect([place.ownerId, place.positionSeconds]).toEqual([file, 600]);
  });

  it("stops following the feed without touching the files", async () => {
    const { lib } = await library();
    const show = await folderShow(lib.id, { followsFeed: true });
    const file = await fileEpisode(lib.id, show.id, "43 - Wrath of the Khans I.mp3");
    await applyFeedToFolderPodcast({ id: show.id, libraryId: lib.id, followsFeed: true }, feedOf([item("n", "71 - New One")]));
    expect(await episodesOf(show.id)).toHaveLength(2);
    expect(await removeFeed(show.id)).toBe(true);
    expect((await episodesOf(show.id)).map((e) => e.id)).toEqual([file]);
    expect((await db.select().from(podcasts).where(eq(podcasts.id, show.id)))[0].followsFeed).toBe(false);
    expect(await removeFeed(show.id)).toBe(false); // a folder podcast itself is never removed
  });

  it("takes in a feed podcast the library already follows once the folder is found to be the same show", async () => {
    const { lib, owner } = await library();
    const { podcastId: feedId } = await addFeed(lib.id, "http://feeds.example/hh.xml", reader(feedOf([item("n", "71 - New One")], "Unrelated Name"), "http://feeds.example/hh.xml"));
    await db.insert(viewerPodcastPrefs).values({ viewerId: owner.viewer.id, podcastId: feedId, speed: 1.5 });
    const show = await folderShow(lib.id, { feedUrl: "https://feeds.example/hh.xml", matchStatus: "matched" });
    await fileEpisode(lib.id, show.id, "43 - Wrath of the Khans I.mp3");
    expect(await absorbFeedPodcast(show.id)).toBe(true);
    expect(await db.select({ id: podcasts.id }).from(podcasts).where(eq(podcasts.libraryId, lib.id))).toEqual([{ id: show.id }]);
    const eps = await episodesOf(show.id);
    expect(eps.map((e) => e.name)).toEqual(["43 - Wrath of the Khans I", "71 - New One"]);
    expect(eps[1].boxFolderId.startsWith(`feed:${show.id}:`)).toBe(true);
    expect((await db.select().from(viewerPodcastPrefs).where(eq(viewerPodcastPrefs.podcastId, show.id)))[0].speed).toBe(1.5);
    // Reading the feed again finds those episodes rather than adding them twice.
    await applyFeedToFolderPodcast({ id: show.id, libraryId: lib.id, followsFeed: true }, feedOf([item("n", "71 - New One")]));
    expect(await episodesOf(show.id)).toHaveLength(2);
  });
});


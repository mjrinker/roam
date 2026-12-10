/** Looking podcasts up in the directory and reading their feeds: what is filled in, what is never replaced, and how often it is tried. */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

const h = vi.hoisted(() => ({ testDb: null as unknown as { db: import("@/lib/playlists/test-db").TestDb } }));
vi.mock("@/lib/db/client", async () => {
  const { createTestDb } = await import("@/lib/playlists/test-db");
  h.testDb = await createTestDb();
  return { db: h.testDb.db };
});

import { mediaFiles, podcasts, titles } from "@/lib/db/schema";
import { makeAccount, makeLibrary, makeServer, makeTitle, type TestDb } from "@/lib/playlists/test-db";
import type { AppleResult } from "./apple";
import type { ParsedFeed } from "./feed";
import { FEED_REFRESH_MS, matchPodcasts } from "./match";

let db: TestDb;
beforeAll(() => {
  db = h.testDb.db;
});

let n = 0;
async function library() {
  const owner = await makeAccount(db, `o${++n}`);
  const server = await makeServer(db, owner.accountId);
  return makeLibrary(db, server.id, "podcasts");
}
async function podcast(libraryId: string, name: string, over: Partial<typeof podcasts.$inferInsert> = {}) {
  const [p] = await db.insert(podcasts).values({ libraryId, source: "folder", sourceKey: over.sourceKey ?? name, name, sortKey: name.toLowerCase(), ...over }).returning();
  return p;
}
const apple = (name: string, extra: Partial<AppleResult> = {}): AppleResult => ({ appleId: 42, name, author: "Host", feedUrl: "https://feeds.example/show", artworkUrl: "https://img.example/600.jpg", websiteUrl: "https://podcasts.apple.com/x", ...extra });
const feed: ParsedFeed = {
  title: "Show",
  author: "Feed Author",
  description: "From the feed.",
  imageUrl: "https://img.example/feed.jpg",
  websiteUrl: null,
  episodes: [{ guid: "g1", title: "First Episode", description: "Feed words.", publishedAt: new Date("2021-04-01T10:00:00Z"), audioUrl: null, audioType: null, sizeBytes: null, durationSeconds: null, imageUrl: null }],
};

describe("matching podcasts", () => {
  it("fills in author, picture, website and feed, then the feed's description and the episodes' dates", async () => {
    const lib = await library();
    const p = await podcast(lib.id, "Show");
    const ep = await makeTitle(db, lib.id, { kind: "audiobook", name: "First Episode", podcastId: p.id, releasedAt: new Date("2023-01-01T00:00:00Z"), releasedAtSource: "tag" });
    await db.insert(mediaFiles).values({ ownerKind: "title", ownerId: ep.id, partIndex: 0, boxFileId: `b${++n}`, filename: "first.mp3" });
    const searched: string[] = [];
    await matchPodcasts(lib.id, Infinity, [], { search: async (name) => (searched.push(name), [apple("Show")]), readFeed: async () => feed });
    expect(searched).toEqual(["Show"]);
    const [row] = await db.select().from(podcasts).where(eq(podcasts.id, p.id));
    expect(row).toMatchObject({ matchStatus: "matched", appleId: 42, author: "Host", artworkUrl: "https://img.example/600.jpg", artworkSource: "online", feedUrl: "https://feeds.example/show", description: "From the feed.", fetchError: null });
    const [e] = await db.select().from(titles).where(eq(titles.id, ep.id));
    expect([e.releasedAt?.toISOString(), e.releasedAtSource, e.overview]).toEqual(["2021-04-01T10:00:00.000Z", "feed", "Feed words."]);
  });

  it("never replaces the folder's picture, nor an author or description already there", async () => {
    const lib = await library();
    const p = await podcast(lib.id, "Show", { artworkUrl: "/own.jpg", artworkSource: "folder", author: "Mine", description: "Mine too." });
    await matchPodcasts(lib.id, Infinity, [], { search: async () => [apple("Show")], readFeed: async () => feed });
    const [row] = await db.select().from(podcasts).where(eq(podcasts.id, p.id));
    expect([row.artworkUrl, row.artworkSource, row.author, row.description]).toEqual(["/own.jpg", "folder", "Mine", "Mine too."]);
  });

  it("marks a podcast the directory doesn't know unmatched, retries a failed lookup a few times, and leaves Other episodes alone", async () => {
    const lib = await library();
    const unknown = await podcast(lib.id, "Family Recordings");
    const flaky = await podcast(lib.id, "Flaky");
    await podcast(lib.id, "Other episodes", { sourceKey: "loose" });
    const asked: string[] = [];
    const errors: string[] = [];
    let clock = new Date("2025-01-01T00:00:00Z");
    const deps = { now: () => clock, search: async (name: string) => { asked.push(name); if (name === "Flaky") throw new Error("down"); return [apple("Something Else")]; }, readFeed: async () => feed };
    await matchPodcasts(lib.id, Infinity, errors, deps);
    expect(asked.sort()).toEqual(["Family Recordings", "Flaky"]);
    expect(errors).toEqual(["podcast lookup Flaky: down"]);
    expect((await db.select().from(podcasts).where(eq(podcasts.id, unknown.id)))[0].matchStatus).toBe("unmatched");
    await matchPodcasts(lib.id, Infinity, errors, deps); // too soon: not asked again
    expect(asked).toHaveLength(2);
    for (let i = 0; i < 4; i++) {
      clock = new Date(clock.getTime() + 7 * 3600_000);
      await matchPodcasts(lib.id, Infinity, [], deps);
    }
    expect(asked.filter((a) => a === "Flaky")).toHaveLength(3); // three tries in all
    expect((await db.select().from(podcasts).where(eq(podcasts.id, flaky.id)))[0]).toMatchObject({ matchStatus: "pending", matchAttempts: 3 });
  });

  it("reads a feed again only after a day, and notes a feed that fails", async () => {
    const lib = await library();
    const p = await podcast(lib.id, "Show", { matchStatus: "matched", feedUrl: "https://feeds.example/show" });
    let reads = 0;
    let clock = new Date("2025-01-01T00:00:00Z");
    const deps = { now: () => clock, search: async () => [], readFeed: async () => { reads++; throw new Error("HTTP 404"); } };
    await matchPodcasts(lib.id, Infinity, [], deps);
    expect((await db.select().from(podcasts).where(eq(podcasts.id, p.id)))[0].fetchError).toBe("HTTP 404");
    await matchPodcasts(lib.id, Infinity, [], deps);
    expect(reads).toBe(1);
    clock = new Date(clock.getTime() + FEED_REFRESH_MS + 1000);
    await matchPodcasts(lib.id, Infinity, [], deps);
    expect(reads).toBe(2);
  });
});

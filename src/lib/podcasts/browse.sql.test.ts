/** Reading a podcast library as a profile sees it: library access and the age limit first, then counts, order and choices. */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

const h = vi.hoisted(() => ({ testDb: null as unknown as { db: import("@/lib/playlists/test-db").TestDb } }));
vi.mock("@/lib/db/client", async () => {
  const { createTestDb } = await import("@/lib/playlists/test-db");
  h.testDb = await createTestDb();
  return { db: h.testDb.db };
});

import { libraries, mediaFiles, podcasts, viewerPodcastPrefs, watchState } from "@/lib/db/schema";
import { joinServer, makeAccount, makeLibrary, makeServer, makeTitle, type TestDb } from "@/lib/playlists/test-db";
import { getPodcast, listPodcasts, podcastEpisodeIds } from "./browse";

let db: TestDb;
beforeAll(async () => {
  await import("@/lib/db/client"); // builds the test database (the module under test takes it as an argument)
  db = h.testDb.db;
});

let n = 0;
async function setup() {
  const owner = await makeAccount(db, `o${++n}`);
  const server = await makeServer(db, owner.accountId);
  const lib = await makeLibrary(db, server.id, "podcasts", "everyone");
  const member = await makeAccount(db, `m${++n}`);
  await joinServer(db, server.id, member.accountId);
  const scope = (maxAge: number | null = null) => ({
    actor: { serverId: server.id, accountId: member.accountId, isAdmin: false },
    viewer: { id: member.viewer.id, locale: "en-US", maxAge, allowUnrated: true },
  });
  return { server, lib, member, scope };
}
async function podcast(libraryId: string, name: string, over: Partial<typeof podcasts.$inferInsert> = {}) {
  const [p] = await db.insert(podcasts).values({ libraryId, source: "folder", sourceKey: `${name}-${++n}`, name, sortKey: name.toLowerCase(), ...over }).returning();
  return p;
}
async function episode(libraryId: string, podcastId: string, name: string, releasedAt: string | null, over: Parameters<typeof makeTitle>[2] = {}) {
  const t = await makeTitle(db, libraryId, { kind: "audiobook", name, podcastId, releasedAt: releasedAt ? new Date(releasedAt) : null, sortKey: name.toLowerCase(), ...over });
  await db.insert(mediaFiles).values({ ownerKind: "title", ownerId: t.id, partIndex: 0, boxFileId: `b${++n}`, filename: `${name}.mp3`, durationSeconds: 600 });
  return t;
}

describe("a podcast library's podcasts", () => {
  it("lists those with episodes this profile may see, newest episode first, with counts and a picture", async () => {
    const { lib, member, scope } = await setup();
    const a = await podcast(lib.id, "Alpha", { artworkUrl: "/own.jpg" });
    const b = await podcast(lib.id, "Bravo");
    await podcast(lib.id, "Empty");
    const adult = await podcast(lib.id, "Late Night");
    const a1 = await episode(lib.id, a.id, "A1", "2024-01-01T12:00:00Z");
    await episode(lib.id, a.id, "A2", "2024-02-01T12:00:00Z");
    await episode(lib.id, b.id, "B1", "2024-03-01T12:00:00Z", { posterUrl: "/b1.jpg" });
    await episode(lib.id, adult.id, "X", "2024-04-01T12:00:00Z", { ratingAges: { ANY: 18 } });
    await db.insert(watchState).values({ viewerId: member.viewer.id, ownerKind: "title", ownerId: a1.id, positionSeconds: 600, finished: true });

    const cards = await listPodcasts(db, { ...scope(12), libraryId: lib.id });
    expect(cards!.map((c) => [c.name, c.episodeCount, c.unplayedCount, c.artworkUrl])).toEqual([
      ["Bravo", 1, 1, "/b1.jpg"],
      ["Alpha", 2, 1, "/own.jpg"],
    ]);
    expect((await listPodcasts(db, { ...scope(null), libraryId: lib.id }))!.map((c) => c.name)).toEqual(["Late Night", "Bravo", "Alpha"]);
  });

  it("is nothing for a library this profile can't see, or one that isn't a podcast library", async () => {
    const { lib, server, scope } = await setup();
    await db.update(libraries).set({ access: "restricted" }).where(eq(libraries.id, lib.id));
    expect(await listPodcasts(db, { ...scope(), libraryId: lib.id })).toBeNull();
    const music = await makeLibrary(db, server.id, "music");
    expect(await listPodcasts(db, { ...scope(), libraryId: music.id })).toBeNull();
  });
});

describe("one podcast", () => {
  it("lists its episodes newest first (undated last) with where this profile left off, or oldest first when it chose so", async () => {
    const { lib, member, scope } = await setup();
    const p = await podcast(lib.id, "Show", { description: "About things." });
    const old = await episode(lib.id, p.id, "Old", "2023-01-01T12:00:00Z");
    const mid = await episode(lib.id, p.id, "Mid", "2023-06-01T12:00:00Z");
    const undated = await episode(lib.id, p.id, "Undated", null);
    await episode(lib.id, p.id, "Hidden", "2024-01-01T12:00:00Z", { ratingAges: { ANY: 18 } });
    await db.insert(watchState).values({ viewerId: member.viewer.id, ownerKind: "title", ownerId: mid.id, positionSeconds: 120, finished: false });

    const page = (await getPodcast(db, { ...scope(12), podcastId: p.id }))!;
    expect(page.podcast).toMatchObject({ name: "Show", description: "About things.", episodeCount: 3, libraryId: lib.id });
    expect(page.episodes.map((e) => [e.name, e.positionSeconds, e.finished, e.durationSeconds])).toEqual([
      ["Mid", 120, false, 600],
      ["Old", 0, false, 600],
      ["Undated", 0, false, 600],
    ]);
    expect([page.oldestFirst, page.speed]).toEqual([false, null]);

    await db.insert(viewerPodcastPrefs).values({ viewerId: member.viewer.id, podcastId: p.id, oldestFirst: true, speed: 1.5 });
    expect(await podcastEpisodeIds(db, { ...scope(12), podcastId: p.id })).toEqual([undated.id, old.id, mid.id]);
    expect((await getPodcast(db, { ...scope(12), podcastId: p.id }))!.speed).toBe(1.5);
  });

  it("is nothing when all its episodes are hidden, or its library can't be seen", async () => {
    const { lib, scope } = await setup();
    const p = await podcast(lib.id, "Late");
    await episode(lib.id, p.id, "X", "2024-01-01T12:00:00Z", { ratingAges: { ANY: 18 } });
    expect(await getPodcast(db, { ...scope(12), podcastId: p.id })).toBeNull();
    expect(await getPodcast(db, { ...scope(null), podcastId: p.id })).not.toBeNull();
    await db.update(libraries).set({ access: "restricted" }).where(eq(libraries.id, lib.id));
    expect(await getPodcast(db, { ...scope(null), podcastId: p.id })).toBeNull();
  });
});

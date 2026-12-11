/** A podcast library scanned: a folder per podcast, episodes dated, loose files placed by their tags, the folder's picture kept. */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { and, asc, eq } from "drizzle-orm";

const h = vi.hoisted(() => ({
  testDb: null as unknown as { db: import("@/lib/playlists/test-db").TestDb },
  tree: new Map<string, import("@/lib/storage/provider").StorageEntry[]>(),
  bytes: new Map<string, Uint8Array>(),
}));
vi.mock("@/lib/db/client", async () => {
  const { createTestDb } = await import("@/lib/playlists/test-db");
  h.testDb = await createTestDb();
  return { db: h.testDb.db };
});

import { artworkImages, podcasts, titles } from "@/lib/db/schema";
import { makeAccount, makeLibrary, makeServer, type TestDb } from "@/lib/playlists/test-db";
import type { StorageEntry, StorageProvider } from "@/lib/storage/provider";
import { syncVideoTopFolder } from "@/lib/scan/video-library";
import { PODCASTS_PROFILE } from "@/lib/scan/tree-profile";
import { organizePodcastLibrary } from "./organize";

let db: TestDb;
beforeAll(() => {
  db = h.testDb.db;
});

let n = 0;
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const file = (name: string, opts: { modifiedAt?: Date; bytes?: Uint8Array } = {}): StorageEntry => {
  const id = `f${++n}`;
  if (opts.bytes) h.bytes.set(id, opts.bytes);
  return { id, name, kind: "file", sizeBytes: opts.bytes?.length ?? 5_000_000, modifiedAt: opts.modifiedAt, createdAt: opts.modifiedAt } as StorageEntry;
};
const folder = (name: string, children: StorageEntry[]): StorageEntry => {
  const e = { id: `d${++n}`, name, kind: "folder" } as StorageEntry;
  h.tree.set(e.id, children);
  return e;
};
const provider = {
  listFolder: async (id: string) => h.tree.get(id) ?? [],
  fetchByteRange: async (id: string, s: number, e: number) => h.bytes.get(id)!.slice(s, e + 1).buffer,
} as unknown as StorageProvider;

async function library() {
  const owner = await makeAccount(db, `o${++n}`);
  const server = await makeServer(db, owner.accountId);
  return makeLibrary(db, server.id, "podcasts", "everyone");
}
const scan = (libraryId: string, top: StorageEntry) =>
  syncVideoTopFolder(provider, libraryId, top, { afterSub: null, errors: [], budgetExhausted: () => false, onUnitDone: async () => true, retryDelayMs: 0, profile: PODCASTS_PROFILE });

describe("scanning a podcast library", () => {
  it("makes a podcast of each top folder, with every episode inside it however deep, dated by its name or the file's date", async () => {
    const lib = await library();
    const may = new Date("2024-05-20T08:00:00Z");
    const top = folder("Hardcore History", [
      file("2024-03-05 - Supernova in the East.mp3"),
      file("Wrath of the Khans.mp3", { modifiedAt: may }),
      folder("Bonus", [file("Q&A.m4a")]),
      file("notes.txt"),
    ]);
    await scan(lib.id, top);
    await organizePodcastLibrary(lib.id);

    const [pod] = await db.select().from(podcasts).where(eq(podcasts.libraryId, lib.id));
    expect(pod).toMatchObject({ source: "folder", sourceKey: "Hardcore History", name: "Hardcore History", sortKey: "hardcore history" });
    const eps = await db.select().from(titles).where(eq(titles.libraryId, lib.id)).orderBy(asc(titles.name));
    expect(eps.map((e) => [e.name, e.podcastId === pod.id, e.releasedAt?.toISOString() ?? null, e.releasedAtSource])).toEqual([
      ["Q&A", true, null, null],
      ["Supernova in the East", true, "2024-03-05T12:00:00.000Z", "name"], // named after the file, its date dropped
      ["Wrath of the Khans", true, may.toISOString(), "storage"],
    ]);
  });

  it("never replaces a date from the tags with a guess, and groups loose files by the podcast their tags name", async () => {
    const lib = await library();
    const ep = file("Episode 1.mp3", { modifiedAt: new Date("2020-01-01T00:00:00Z") });
    const top = folder("Radiolab", [ep]);
    await scan(lib.id, top);
    await db.update(titles).set({ releasedAt: new Date("2019-06-01T12:00:00Z"), releasedAtSource: "tag" }).where(eq(titles.libraryId, lib.id));
    await scan(lib.id, top);
    const [t] = await db.select().from(titles).where(eq(titles.libraryId, lib.id));
    expect([t.releasedAt?.toISOString(), t.releasedAtSource]).toEqual(["2019-06-01T12:00:00.000Z", "tag"]);

    // Loose files (the library's own top folder): by the album tag, else "Other episodes".
    const loose = await db.insert(titles).values([
      { libraryId: lib.id, kind: "audiobook", name: "A", boxFolderId: `file:x${++n}`, folderPath: "", seriesName: "The Daily" },
      { libraryId: lib.id, kind: "audiobook", name: "B", boxFolderId: `file:x${++n}`, folderPath: "", seriesName: null },
    ]).returning({ id: titles.id });
    await organizePodcastLibrary(lib.id);
    const names = await db.select({ name: podcasts.name, key: podcasts.sourceKey }).from(podcasts).where(eq(podcasts.libraryId, lib.id)).orderBy(asc(podcasts.sortKey));
    expect(names).toEqual([{ name: "The Daily", key: "album:the daily" }, { name: "Radiolab", key: "Radiolab" }, { name: "Other episodes", key: "loose" }]);
    expect(loose).toHaveLength(2);
  });

  it("keeps the feed's name for an episode found by its tags or audio file until the file is renamed, then looks for it afresh", async () => {
    const lib = await library();
    const ep = file("8253527_abc.mp3");
    await scan(lib.id, folder("Show", [ep]));
    await db.update(titles).set({ name: "The Feed's Title", nameSource: "online", metadataStatus: "matched" }).where(eq(titles.libraryId, lib.id));
    await scan(lib.id, folder("Show", [ep]));
    const view = async () => (await db.select().from(titles).where(eq(titles.libraryId, lib.id))).map((t) => [t.name, t.nameSource, t.metadataStatus])[0];
    expect(await view()).toEqual(["The Feed's Title", "online", "matched"]);
    await scan(lib.id, folder("Show", [{ ...ep, name: "2020-02-02 - My Own Name.mp3" }]));
    expect(await view()).toEqual(["My Own Name", "filename", "pending"]);
  });

  it("removes a podcast left with no episodes", async () => {
    const lib = await library();
    await scan(lib.id, folder("Gone Show", [file("Ep.mp3")]));
    await organizePodcastLibrary(lib.id);
    await db.update(titles).set({ folderPath: "Other Show" }).where(eq(titles.libraryId, lib.id)); // the file moved folders
    await organizePodcastLibrary(lib.id);
    expect((await db.select({ name: podcasts.name }).from(podcasts).where(eq(podcasts.libraryId, lib.id))).map((p) => p.name)).toEqual(["Other Show"]);
  });

  it("keeps the folder's picture as the podcast's, reads it again only when it changes, and lets it go when it is removed", async () => {
    const lib = await library();
    const t1 = new Date("2024-01-01T00:00:00Z");
    const cover = file("cover.jpg", { bytes: JPEG, modifiedAt: t1 });
    const top = folder("Serial", [file("S1E1.mp3"), cover]);
    await scan(lib.id, top);
    let [pod] = await db.select().from(podcasts).where(and(eq(podcasts.libraryId, lib.id), eq(podcasts.sourceKey, "Serial")));
    expect(pod.artworkSource).toBe("folder");
    expect(pod.artworkUrl).toMatch(new RegExp(`^/api/podcasts/${pod.id}/artwork\\?v=\\d+$`));
    const hash = pod.artworkImageHash!;
    expect(await db.select({ hash: artworkImages.hash }).from(artworkImages).where(eq(artworkImages.hash, hash))).toHaveLength(1);

    h.bytes.delete(cover.id); // unchanged: never fetched again (a fetch would now fail)
    await scan(lib.id, top);

    h.tree.set(top.id, [file("S1E1.mp3")]);
    await scan(lib.id, top);
    [pod] = await db.select().from(podcasts).where(eq(podcasts.id, pod.id));
    expect([pod.artworkUrl, pod.artworkSource, pod.artworkImageHash]).toEqual([null, null, null]);
    expect(await db.select({ hash: artworkImages.hash }).from(artworkImages).where(eq(artworkImages.hash, hash))).toEqual([]);
  });
});

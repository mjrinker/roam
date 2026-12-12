/** Chapters end to end through the database: chapter files beside videos, what a re-read leaves alone, and the play manifest's chapters. */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

const h = vi.hoisted(() => ({
  testDb: null as unknown as { db: import("@/lib/playlists/test-db").TestDb },
  embedded: null as { title: string; startSeconds: number }[] | null,
}));
vi.mock("@/lib/db/client", async () => {
  const { createTestDb } = await import("@/lib/playlists/test-db");
  h.testDb = await createTestDb();
  return { db: h.testDb.db };
});
vi.mock("@/lib/storage/box", () => ({
  createBoxProviderForServer: () => ({
    getStreamingUrl: async (id: string) => ({ url: `https://orig/${id}`, expiresAt: new Date(Date.now() + 60_000) }),
  }),
}));
vi.mock("@/lib/scan/mp4-duration", async (orig) => ({
  ...(await orig<typeof import("@/lib/scan/mp4-duration")>()),
  probeMp4: async () => ({ durationSeconds: 100, chapters: h.embedded, chaptersSource: "qt", audioCodec: null, videoCodec: null, codecsProbed: true }),
}));

import { mediaFiles } from "@/lib/db/schema";
import { makeAccount, makeLibrary, makeServer, makeTitle, type TestDb } from "@/lib/playlists/test-db";
import { buildPlayManifest } from "@/lib/player/manifest";
import { readChaptersForPending, pendingChapterReadCondition } from "@/lib/scan/media-files";
import { matchChapterFiles, syncChapterFiles } from "@/lib/scan/chapter-files";
import type { StorageEntry } from "@/lib/storage/provider";
import { chaptersFromRows } from "./rows";

let db: TestDb;
beforeAll(() => {
  db = h.testDb.db;
});

let n = 0;
async function movie(parts: { durationSeconds: number; chapters?: { title: string; startSeconds: number }[] | null }[]) {
  const owner = await makeAccount(db, "o");
  const server = await makeServer(db, owner.accountId);
  const lib = await makeLibrary(db, server.id, "movies", "everyone");
  const t = await makeTitle(db, lib.id, { kind: "movie", boxFolderId: `file:c${++n}` });
  const ids: string[] = [];
  for (const [i, p] of parts.entries()) {
    ids.push(`cbox${n}-${i}`);
    await db.insert(mediaFiles).values({ ownerKind: "title", ownerId: t.id, partIndex: i, boxFileId: ids[i], filename: `Movie - pt${i + 1}.mp4`, sizeBytes: 1000, container: "mp4", probeStatus: "ok", durationSeconds: p.durationSeconds, chapters: p.chapters ?? null });
  }
  return { t, server, owner, ids };
}
const entry = (id: string, name: string, sizeBytes = 100): StorageEntry => ({ id, name, kind: "file", sizeBytes });
const textProvider = (files: Record<string, string>) => ({
  fetchByteRange: async (id: string, start: number, end: number) => new TextEncoder().encode(files[id].slice(start, end + 1)).buffer as ArrayBuffer,
});
const rowOf = async (boxFileId: string) => (await db.select().from(mediaFiles).where(eq(mediaFiles.boxFileId, boxFileId)))[0];

describe("matching chapter files to videos", () => {
  it("matches on the video's name without its extension, ignoring case, and prefers XML", () => {
    const m = matchChapterFiles([entry("v1", "The Matrix (1999).mp4"), entry("c1", "the matrix (1999).chapters.txt"), entry("c2", "The Matrix (1999).chapters.xml"), entry("v2", "Other.mp4"), entry("c3", "Unrelated.chapters.xml"), entry("x", "Matrix-trailer.mp4")]);
    expect(m.find((x) => x.file.id === "v1")?.chapterFile?.id).toBe("c2");
    expect(m.find((x) => x.file.id === "v2")?.chapterFile).toBeNull();
    expect(m.some((x) => x.file.id === "x")).toBe(false); // an extra is not a film
  });
});

describe("which chapter file a video uses", () => {
  const listing = [
    entry("ext1", "Movie (2020) {edition-Extended} - 1080p - pt1.mp4"),
    entry("ext2", "Movie (2020) {edition-Extended} - 1080p - pt2.mp4"),
    entry("th", "Movie (2020) - 1080p.mp4"),
    entry("th480", "Movie (2020) - 480p.mp4"),
    entry("own", "Movie (2020) - 480p.chapters.xml"),
    entry("ed", "Movie (2020) {edition-Extended}.metadata.txt"),
    entry("all", "Movie (2020).chapters.txt"),
    entry("folder", "chapters.txt"),
  ];
  const uses = (m: ReturnType<typeof matchChapterFiles>, id: string) => {
    const x = m.find((v) => v.file.id === id);
    return [x?.chapterFile?.id ?? null, x?.scope ?? null];
  };
  it("prefers the video's own name, then the longest name in front of it", () => {
    const m = matchChapterFiles(listing, { folderWide: true });
    expect(uses(m, "th480")).toEqual(["own", "file"]);
    expect(uses(m, "ext1")).toEqual(["ed", "playback"]);
    expect(uses(m, "ext2")).toEqual(["ed", "playback"]);
    expect(uses(m, "th")).toEqual(["all", "playback"]);
  });
  it("uses the folder's own file only for what nothing else covers, and only where it is allowed", () => {
    const loose = [entry("a", "Movie (2020).mp4"), entry("b", "Other (2021).mp4"), entry("folder", "chapters.txt"), entry("o", "Other (2021).chapters.txt")];
    expect(uses(matchChapterFiles(loose, { folderWide: true }), "a")).toEqual(["folder", "playback"]);
    expect(uses(matchChapterFiles(loose, { folderWide: true }), "b")).toEqual(["o", "file"]);
    expect(uses(matchChapterFiles(loose), "a")).toEqual([null, null]);
  });
  it("never lets one cut's file cover another edition's videos", () => {
    const m = matchChapterFiles([entry("ext", "Movie (2020) {edition-Extended} - pt1.mp4"), entry("th", "Movie (2020) - pt1.mp4"), entry("all", "Movie (2020).chapters.txt")], { folderWide: true });
    expect(uses(m, "th")).toEqual(["all", "playback"]);
    expect(uses(m, "ext")).toEqual([null, null]);
  });
  it("matches episodes by their marker as the file writes it, with or without more of the name", () => {
    const season = [
      entry("e1", "Show - S01E01 - Pilot.mp4"),
      entry("e2a", "Show - S01E02 - The Job - pt1.mp4"),
      entry("e2b", "Show - S01E02 - The Job - pt2.mp4"),
      entry("e3", "Show - S01E03 - 720p.mp4"),
      entry("e10", "Show - S01E10.mp4"),
      entry("e56", "Show - S01E05-E06 - Two Parter.mp4"),
      entry("c1", "S01E01.chapters.txt"),
      entry("c1long", "Show - S01E01 - Pilot.metadata.txt"),
      entry("c2", "s01e02.chapters.xml"),
      entry("c3", "S01E03 - wrong title.chapters.txt"),
      entry("c5", "S01E05.chapters.txt"),
      entry("c56", "S01E05-E06.chapters.txt"),
      entry("folder", "chapters.txt"),
    ];
    const m = matchChapterFiles(season, { episodes: true });
    expect(uses(m, "e1")).toEqual(["c1long", "file"]); // the video's exact name wins
    expect(uses(m, "e2a")).toEqual(["c2", "playback"]);
    expect(uses(m, "e2b")).toEqual(["c2", "playback"]);
    expect(uses(m, "e3")).toEqual([null, null]); // more name than the marker, and it isn't this video's
    expect(uses(m, "e10")).toEqual([null, null]); // "S01E01" is not "S01E10", and no plain chapters.txt in a season
    expect(uses(m, "e56")).toEqual(["c56", "playback"]);
    expect(uses(matchChapterFiles([entry("x", "Show 1x03.mp4"), entry("c", "1x03.chapters.txt"), entry("d", "S01E03.chapters.txt")], { episodes: true }), "x")).toEqual(["c", "playback"]);
    expect(uses(matchChapterFiles([entry("e", "Show - S01E01 - Pilot.mp4"), entry("short", "S01E01.chapters.txt"), entry("long", "S01E01 - Pilot.chapters.txt")], { episodes: true }), "e")).toEqual(["long", "playback"]);
    // Only in a season's folder.
    expect(uses(matchChapterFiles(season), "e1")).toEqual(["c1long", "file"]);
    expect(uses(matchChapterFiles([entry("e1", "Show - S01E01 - Pilot.mp4"), entry("c1", "S01E01.chapters.txt")]), "e1")).toEqual([null, null]);
  });
  it("needs a break in the name after the part in front", () => {
    const m = matchChapterFiles([entry("v", "Movie 2 (2022).mp4"), entry("c", "Movie.chapters.txt")]);
    expect(uses(m, "v")).toEqual([null, null]);
  });
});

describe("chapter files in the database", () => {
  it("stores a chapter file's chapters on the video, and they outrank the video's own on a re-read", async () => {
    const { ids } = await movie([{ durationSeconds: 100, chapters: [{ title: "Chapter 1", startSeconds: 0 }, { title: "Chapter 2", startSeconds: 50 }] }]);
    const listing = [entry(ids[0], "Movie - pt1.mp4"), entry("side1", "Movie - pt1.chapters.txt")];
    await syncChapterFiles(textProvider({ side1: "0:00 Cold open\n0:30 The job" }), listing);
    expect(await rowOf(ids[0])).toMatchObject({ chaptersSource: "file", chapters: [{ title: "Cold open", startSeconds: 0 }, { title: "The job", startSeconds: 30 }] });
    // The video's own chapters are read again (a re-probe, or the backfill): the chapter file's stay.
    h.embedded = [{ title: "Chapter 1", startSeconds: 0 }, { title: "Chapter 2", startSeconds: 99 }];
    await readChaptersForPending(textProvider({}) as never, [await rowOf(ids[0])], Date.now() + 5000);
    expect((await rowOf(ids[0])).chapters?.[0].title).toBe("Cold open");
  });

  it("hands the video back to its own chapters once the chapter file is gone", async () => {
    const { ids } = await movie([{ durationSeconds: 100 }]);
    await syncChapterFiles(textProvider({ s: "0:00 A\n1:00 B" }), [entry(ids[0], "Movie - pt1.mp4"), entry("s", "Movie - pt1.chapters.txt")]);
    expect((await rowOf(ids[0])).chaptersSource).toBe("file");
    await syncChapterFiles(textProvider({}), [entry(ids[0], "Movie - pt1.mp4")]);
    expect(await rowOf(ids[0])).toMatchObject({ chapters: null, chaptersSource: null, chaptersReadAt: null });
  });

  it("ignores an empty or unreadable chapter file and keeps what the video had", async () => {
    const { ids } = await movie([{ durationSeconds: 100, chapters: [{ title: "Keep", startSeconds: 0 }] }]);
    await syncChapterFiles(textProvider({ s: "nothing useful here" }), [entry(ids[0], "Movie - pt1.mp4"), entry("s", "Movie - pt1.chapters.txt")]);
    expect((await rowOf(ids[0])).chapters?.[0].title).toBe("Keep");
    const failing = { fetchByteRange: async () => { throw new Error("network"); } };
    await expect(syncChapterFiles(failing, [entry(ids[0], "Movie - pt1.mp4"), entry("s", "Movie - pt1.chapters.txt")])).resolves.toBeUndefined();
  });

  it("puts a whole-movie chapter file's times on the playback clock across the parts", async () => {
    const c = await movie([
      { durationSeconds: 3000, chapters: [{ title: "Chapter 1", startSeconds: 0 }] },
      { durationSeconds: 3000, chapters: [{ title: "Chapter 1", startSeconds: 0 }] },
    ]);
    const ff = ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\ntitle=Opening\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=2000000\ntitle=Middle\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=4500000\ntitle=End\n";
    await syncChapterFiles(textProvider({ f: ff }), [entry(c.ids[0], "Movie - pt1.mp4"), entry(c.ids[1], "Movie - pt2.mp4"), entry("f", "chapters.txt", ff.length)], { folderWide: true });
    expect(await rowOf(c.ids[0])).toMatchObject({ chaptersSource: "file", chapters: [{ title: "Opening", startSeconds: 0 }, { title: "Middle", startSeconds: 2000 }, { title: "End", startSeconds: 4500 }] });
    expect(await rowOf(c.ids[1])).toMatchObject({ chaptersSource: "file", chapters: [] });
    const r = await buildPlayManifest("title", c.t.id, c.owner.viewer.id, c.server.id);
    expect(r.ok && r.manifest.chapters).toEqual([
      { title: "Opening", startSeconds: 0 },
      { title: "Middle", startSeconds: 2000 },
      { title: "End", startSeconds: 4500 },
    ]);
    // Gone: every part goes back to its own chapters.
    await syncChapterFiles(textProvider({}), [entry(c.ids[0], "Movie - pt1.mp4"), entry(c.ids[1], "Movie - pt2.mp4")], { folderWide: true });
    expect(await rowOf(c.ids[1])).toMatchObject({ chapters: null, chaptersSource: null });
  });

  it("names the video's own chapters in order from a list of names, across its parts", async () => {
    const c = await movie([
      { durationSeconds: 3000, chapters: [{ title: "Chapter 1", startSeconds: 0 }, { title: "Chapter 2", startSeconds: 1000 }] },
      { durationSeconds: 3000, chapters: null },
    ]);
    await db.update(mediaFiles).set({ chaptersSource: "embedded" }).where(eq(mediaFiles.boxFileId, c.ids[0]));
    // The second part's chapters haven't been read yet: they are read from the video now.
    h.embedded = [{ title: "", startSeconds: 0 }, { title: "", startSeconds: 500 }];
    const listing = [entry(c.ids[0], "Movie - pt1.mp4"), entry(c.ids[1], "Movie - pt2.mp4"), entry("n", "Movie.chapters.txt")];
    await syncChapterFiles(textProvider({ n: "Opening\nThe job\nThe chase\n" }), listing);
    expect((await rowOf(c.ids[0])).chapters).toEqual([{ title: "Opening", startSeconds: 0 }, { title: "The job", startSeconds: 1000 }]);
    // More chapters than names: the rest keep the names they had.
    expect((await rowOf(c.ids[1])).chapters).toEqual([{ title: "The chase", startSeconds: 0 }, { title: "Chapter 2", startSeconds: 500 }]);
    // A second scan reads the video again rather than renaming the names it stored.
    h.embedded = [{ title: "Chapter 1", startSeconds: 0 }, { title: "Chapter 2", startSeconds: 1000 }];
    await syncChapterFiles(textProvider({ n: "First\nSecond\nThird\nFourth" }), listing);
    expect((await rowOf(c.ids[0])).chapters?.map((x) => x.title)).toEqual(["First", "Second"]);
    expect((await rowOf(c.ids[1])).chapters?.map((x) => x.title)).toEqual(["Third", "Fourth"]);
  });
});

describe("the chapter backfill", () => {
  it("reads a probed video's own chapters once, and records that it did", async () => {
    const { ids } = await movie([{ durationSeconds: 100 }]);
    h.embedded = [{ title: "Chapter 1", startSeconds: 0 }, { title: "Chapter 2", startSeconds: 40 }];
    const pending = (await db.select().from(mediaFiles).where(pendingChapterReadCondition)).filter((r) => r.boxFileId === ids[0]);
    expect(pending).toHaveLength(1);
    await readChaptersForPending(textProvider({}) as never, pending, Date.now() + 5000);
    expect(await rowOf(ids[0])).toMatchObject({ chaptersSource: "embedded", chapters: h.embedded });
    expect((await db.select().from(mediaFiles).where(pendingChapterReadCondition)).some((r) => r.boxFileId === ids[0])).toBe(false);
  });
});

describe("the play manifest's chapters", () => {
  it("puts each part's chapters on one clock and marks no part boundary of its own", async () => {
    const c = await movie([
      { durationSeconds: 3000, chapters: [{ title: "Chapter 1", startSeconds: 0 }, { title: "Chapter 2", startSeconds: 1500 }] },
      { durationSeconds: 3000, chapters: [{ title: "Chapter 1", startSeconds: 0 }, { title: "Chapter 2", startSeconds: 1000 }] },
    ]);
    const r = await buildPlayManifest("title", c.t.id, c.owner.viewer.id, c.server.id);
    expect(r.ok && r.manifest.chapters).toEqual([
      { title: "Chapter 1", startSeconds: 0 },
      { title: "Chapter 2", startSeconds: 1500 },
      { title: "Chapter 3", startSeconds: 3000 },
      { title: "Chapter 4", startSeconds: 4000 },
    ]);
  });

  it("has no chapters for a film with none, or with only one", async () => {
    const none = await movie([{ durationSeconds: 100 }]);
    const one = await movie([{ durationSeconds: 100, chapters: [{ title: "Chapter 1", startSeconds: 0 }] }]);
    for (const c of [none, one]) {
      const r = await buildPlayManifest("title", c.t.id, c.owner.viewer.id, c.server.id);
      expect(r.ok && r.manifest.chapters).toEqual([]);
    }
  });
});

describe("chaptersFromRows (the details page)", () => {
  it("uses the same clock as the player, and waits for every part's length", () => {
    const row = (partIndex: number, durationSeconds: number | null, chapters: { title: string; startSeconds: number }[]) => ({ partIndex, durationSeconds, trimStartSeconds: null, trimDurationSeconds: null, chapters });
    expect(chaptersFromRows([row(1, 100, [{ title: "B1", startSeconds: 10 }]), row(0, 100, [{ title: "A1", startSeconds: 0 }, { title: "A2", startSeconds: 50 }])]).map((c) => [c.title, c.startSeconds])).toEqual([["A1", 0], ["A2", 50], ["B1", 110]]);
    expect(chaptersFromRows([row(0, null, [{ title: "A1", startSeconds: 0 }, { title: "A2", startSeconds: 50 }])])).toEqual([]);
  });
});

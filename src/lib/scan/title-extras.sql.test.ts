/** A movie's trailers and other extras: found by Plex's naming, kept in step on rescans, and playable through the usual routes. */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

const h = vi.hoisted(() => ({ testDb: null as unknown as { db: import("@/lib/playlists/test-db").TestDb } }));
vi.mock("@/lib/db/client", async () => {
  const { createTestDb } = await import("@/lib/playlists/test-db");
  h.testDb = await createTestDb();
  return { db: h.testDb.db };
});
vi.mock("@/lib/storage/box", () => ({
  createBoxProviderForServer: () => ({ getStreamingUrl: async (id: string) => ({ url: `https://box/${id}`, expiresAt: new Date(Date.now() + 60_000) }) }),
}));
vi.mock("@/lib/auth/guards", () => ({ getCurrentServerMember: async () => null }));

import { libraries, mediaFiles, titleExtras } from "@/lib/db/schema";
import { resolveOwner } from "@/lib/auth/resolve-server";
import { loadExtraForWatch, loadTitleExtras } from "@/lib/extras/load";
import { joinServer } from "@/lib/playlists/test-db";
import { buildPlayManifest } from "@/lib/player/manifest";
import { makeAccount, makeLibrary, makeServer, makeTitle, type TestDb } from "@/lib/playlists/test-db";
import type { StorageEntry } from "@/lib/storage/provider";
import { findExtras, syncTitleExtras } from "./title-extras";

let db: TestDb;
beforeAll(() => {
  db = h.testDb.db;
});

const file = (id: string, name: string, size = 5_000_000): StorageEntry => ({ id, name, kind: "file", sizeBytes: size }) as StorageEntry;
const folder = (id: string, name: string): StorageEntry => ({ id, name, kind: "folder" }) as StorageEntry;
const provider = (listings: Record<string, StorageEntry[] | Error>) => ({
  listFolder: async (id: string) => {
    const l = listings[id];
    if (l instanceof Error) throw l;
    return l ?? [];
  },
});

async function movie() {
  const owner = await makeAccount(db, "o");
  const server = await makeServer(db, owner.accountId);
  const lib = await makeLibrary(db, server.id, "movies", "everyone");
  const film = await makeTitle(db, lib.id, { kind: "movie", ratingAges: { ANY: 0 } });
  return { owner, server, lib, film };
}
const extrasOf = (titleId: string) => db.select().from(titleExtras).where(eq(titleExtras.titleId, titleId));
const filesOf = (ownerId: string) => db.select().from(mediaFiles).where(and(eq(mediaFiles.ownerKind, "extra"), eq(mediaFiles.ownerId, ownerId)));

describe("finding extras in a movie folder", () => {
  it("takes suffixed files and the videos in type-named subfolders, and nothing else", async () => {
    const children = [
      file("m", "Film (2020).mp4"),
      file("t", "Teaser-trailer.mp4"),
      file("v", "Variant-trailer.aac.mp4"), // a remuxed copy, not a separate extra
      file("txt", "Notes-trailer.txt"),
      file("stub", "Stub-trailer.mov", 90), // a 90-byte QuickTime reference stub, not a video
      folder("f1", "Behind The Scenes"),
      folder("f2", "Subs"),
      folder("f3", "Trailers"),
    ];
    const { found, complete } = await findExtras(
      provider({ f1: [file("b1", "Making Of.mp4"), file("b2", "readme.txt")], f2: [file("s1", "Film.en.mp4")], f3: [file("t", "Teaser-trailer.mp4"), file("t2", "Second.mp4")] }),
      children
    );
    expect(complete).toBe(true);
    expect(found.map((f) => [f.category, f.name, f.entry.id])).toEqual([
      ["behindthescenes", "Making Of", "b1"],
      ["trailers", "Second", "t2"],
      ["trailers", "Teaser", "t"], // listed in both places, found once
    ]);
  });
  it("makes the parts of a split extra one extra, in part order, beside the film or in a type-named folder", async () => {
    const { found } = await findExtras(
      provider({ f1: [file("c2", "Interview - pt2.mp4"), file("c1", "Interview - pt1.mp4"), file("c3", "Interview - pt3.mp4"), file("solo", "Other Chat.mp4")] }),
      [
        file("m", "Film (2020).mp4"),
        file("p2", "Making Of-featurette - pt2.mp4"),
        file("p1", "Making Of-featurette - pt1.mp4"),
        file("x", "Making Of-trailer - pt1.mp4"), // same name, another type: another extra
        file("same1", "Teaser-trailer.mp4"),
        file("same2", "Teaser-trailer.mov"), // same name without part numbers: two extras, never joined
        folder("f1", "Interviews"),
      ]
    );
    expect(found.map((f) => [f.category, f.name, f.parts.map((p) => p.id)])).toEqual([
      ["interviews", "Interview", ["c1", "c2", "c3"]],
      ["featurettes", "Making Of", ["p1", "p2"]],
      ["trailers", "Making Of", ["x"]],
      ["interviews", "Other Chat", ["solo"]],
      ["trailers", "Teaser", ["same1"]],
      ["trailers", "Teaser", ["same2"]],
    ]);
    expect(found.every((f) => f.entry === f.parts[0])).toBe(true);
  });
  it("files a suffixed video in a catch-all Other or Extras folder under its own type, and leaves out set-aside originals", async () => {
    const { found } = await findExtras(
      provider({ f1: [file("t1", "Trailer 1-trailer.mp4"), file("t1old", "Trailer 1-trailer.old.mov"), file("o", "Gag Reel.mp4")], f2: [file("b", "Look-featurette.mp4")] }),
      [folder("f1", "Other"), folder("f2", "Behind The Scenes")]
    );
    expect(found.map((f) => [f.category, f.name])).toEqual([
      ["other", "Gag Reel"],
      ["behindthescenes", "Look"], // a named type's folder wins
      ["trailers", "Trailer 1"],
    ]);
  });
  it("says it is incomplete when a subfolder can't be listed", async () => {
    const { found, complete } = await findExtras(provider({ f1: new Error("boom") }), [folder("f1", "Trailers"), file("t", "A-trailer.mp4")]);
    expect([complete, found.map((f) => f.entry.id)]).toEqual([false, ["t"]]);
  });
});

describe("keeping a movie's extras in step with its folder", () => {
  it("adds, renames and removes them, with their files, and leaves them alone when the listing was incomplete", async () => {
    const { film } = await movie();
    const found = async (children: StorageEntry[], listings = {}) => (await findExtras(provider(listings), children)).found;
    await syncTitleExtras(film.id, await found([file("t", "One-trailer.mp4", 10_000_000), file("s", "Opening-scene.mp4", 20_000_000)]));
    let rows = await extrasOf(film.id);
    expect(rows.map((r) => [r.category, r.name]).sort()).toEqual([["scenes", "Opening"], ["trailers", "One"]]);
    const trailer = rows.find((r) => r.boxFileId === "t")!;
    expect((await filesOf(trailer.id)).map((f) => [f.boxFileId, f.filename, f.sizeBytes, f.container, f.partIndex, f.versionLabel])).toEqual([["t", "One-trailer.mp4", 10_000_000, "mp4", 0, ""]]);

    // renamed and moved to another type: same row, new name and type
    await syncTitleExtras(film.id, await found([file("t", "Uno-featurette.mp4", 11_000_000), file("s", "Opening-scene.mp4", 20_000_000)]));
    rows = await extrasOf(film.id);
    expect(rows.find((r) => r.boxFileId === "t")).toMatchObject({ id: trailer.id, category: "featurettes", name: "Uno" });
    expect((await filesOf(trailer.id))[0]).toMatchObject({ filename: "Uno-featurette.mp4", sizeBytes: 11_000_000 });

    // an incomplete listing never removes anything
    await syncTitleExtras(film.id, [], false);
    expect(await extrasOf(film.id)).toHaveLength(2);

    // a complete listing without the scene removes it and its file
    const scene = rows.find((r) => r.boxFileId === "s")!;
    await syncTitleExtras(film.id, await found([file("t", "Uno-featurette.mp4", 11_000_000)]));
    expect((await extrasOf(film.id)).map((r) => r.boxFileId)).toEqual(["t"]);
    expect(await filesOf(scene.id)).toEqual([]);
    await syncTitleExtras(film.id, []);
    expect(await extrasOf(film.id)).toEqual([]);
    expect(await filesOf(trailer.id)).toEqual([]);
  });
  it("keeps a split extra's parts in order as files of one extra, and folds old one-part extras into it", async () => {
    const { film } = await movie();
    const found = async (children: StorageEntry[]) => (await findExtras(provider({}), children)).found;
    // Scanned before parts were understood: each piece was an extra of its own.
    await syncTitleExtras(film.id, [
      { entry: file("p1", "Making Of-featurette - pt1.mp4"), parts: [file("p1", "Making Of-featurette - pt1.mp4")], category: "featurettes", name: "Making Of - pt1" },
      { entry: file("p2", "Making Of-featurette - pt2.mp4"), parts: [file("p2", "Making Of-featurette - pt2.mp4")], category: "featurettes", name: "Making Of - pt2" },
    ]);
    const [first] = (await extrasOf(film.id)).filter((r) => r.boxFileId === "p1");
    // Even from an incomplete listing, a file now known to be a later part stops being an extra by itself.
    await syncTitleExtras(film.id, await found([file("p2", "Making Of-featurette - pt2.mp4"), file("p1", "Making Of-featurette - pt1.mp4")]), false);
    expect((await extrasOf(film.id)).map((r) => [r.id, r.name])).toEqual([[first.id, "Making Of"]]);
    const parts = async () => (await filesOf(first.id)).sort((a, b) => a.partIndex - b.partIndex).map((f) => [f.partIndex, f.boxFileId]);
    expect(await parts()).toEqual([[0, "p1"], [1, "p2"]]);
    // A third part arrives; then the second goes.
    await syncTitleExtras(film.id, await found([file("p1", "Making Of-featurette - pt1.mp4"), file("p3", "Making Of-featurette - pt3.mp4"), file("p2", "Making Of-featurette - pt2.mp4")]));
    expect(await parts()).toEqual([[0, "p1"], [1, "p2"], [2, "p3"]]);
    await syncTitleExtras(film.id, await found([file("p1", "Making Of-featurette - pt1.mp4"), file("p3", "Making Of-featurette - pt3.mp4")]));
    expect(await parts()).toEqual([[0, "p1"], [1, "p3"]]);
  });
  it("never touches another movie's extras", async () => {
    const a = await movie();
    const b = await makeTitle(db, a.lib.id, { kind: "movie" });
    await syncTitleExtras(a.film.id, (await findExtras(provider({}), [file("same", "X-trailer.mp4")])).found);
    await syncTitleExtras(b.id, (await findExtras(provider({}), [file("same", "X-trailer.mp4")])).found);
    await syncTitleExtras(b.id, []);
    expect(await extrasOf(a.film.id)).toHaveLength(1);
    expect(await extrasOf(b.id)).toEqual([]);
  });
});

describe("showing and playing extras", () => {
  it("lists only the ones that are ready, grouped in the usual order, A to Z", async () => {
    const { film } = await movie();
    await syncTitleExtras(film.id, (await findExtras(provider({}), [file("1", "Zed-trailer.mp4"), file("2", "Alpha-trailer.mp4"), file("3", "Chat-interview.mp4"), file("4", "Notready-short.mp4")])).found);
    for (const [boxId, seconds] of [["1", 60], ["2", 90], ["3", 300]] as const) await db.update(mediaFiles).set({ durationSeconds: seconds, probeStatus: "ok" }).where(and(eq(mediaFiles.ownerKind, "extra"), eq(mediaFiles.boxFileId, boxId)));
    const groups = await loadTitleExtras(db, film.id);
    expect(groups.map((g) => [g.category, g.items.map((i) => [i.name, i.durationSeconds])])).toEqual([
      ["trailers", [["Alpha", 90], ["Zed", 60]]],
      ["interviews", [["Chat", 300]]],
    ]);
    expect(await loadTitleExtras(db, (await makeTitle(db, (await movie()).lib.id, { kind: "movie" })).id)).toEqual([]);
  });
  it("lists a split extra once, as long as its parts together, and only once every part is ready", async () => {
    const { film, server, owner } = await movie();
    await syncTitleExtras(film.id, (await findExtras(provider({}), [file("a", "Making Of-featurette - pt1.mp4"), file("b", "Making Of-featurette - pt2.mp4")])).found);
    await db.update(mediaFiles).set({ durationSeconds: 100, probeStatus: "ok" }).where(and(eq(mediaFiles.ownerKind, "extra"), eq(mediaFiles.boxFileId, "a")));
    expect(await loadTitleExtras(db, film.id)).toEqual([]); // the second part isn't probed yet
    await db.update(mediaFiles).set({ durationSeconds: 50, probeStatus: "ok" }).where(and(eq(mediaFiles.ownerKind, "extra"), eq(mediaFiles.boxFileId, "b")));
    const [extra] = await extrasOf(film.id);
    expect(await loadTitleExtras(db, film.id)).toEqual([{ category: "featurettes", items: [{ id: extra.id, name: "Making Of", category: "featurettes", durationSeconds: 150 }] }]);
    // It plays as one video, the parts one after the other.
    const r = await buildPlayManifest("extra", extra.id, owner.viewer.id, server.id);
    expect(r.ok && [r.manifest.durationSeconds, r.manifest.segments.map((s) => [s.url, s.startSeconds])]).toEqual([150, [["https://box/a", 0], ["https://box/b", 100]]]);
  });
  it("leaves out an extra in a format browsers can't play, but keeps it recorded", async () => {
    const { film } = await movie();
    await syncTitleExtras(film.id, (await findExtras(provider({}), [file("a", "Good-trailer.mp4"), file("b", "Old-trailer.mov"), file("c", "OldSound-trailer.mov")])).found);
    const codecs: Record<string, [string | null, string | null]> = { a: ["avc1", "mp4a"], b: ["svq3", "qdm2"], c: ["avc1", "qdm2"] };
    for (const [id, [v, a]] of Object.entries(codecs)) await db.update(mediaFiles).set({ durationSeconds: 60, probeStatus: "ok", videoCodec: v, audioCodec: a }).where(and(eq(mediaFiles.ownerKind, "extra"), eq(mediaFiles.boxFileId, id)));
    expect((await loadTitleExtras(db, film.id)).flatMap((g) => g.items.map((i) => i.name))).toEqual(["Good"]);
    expect(await extrasOf(film.id)).toHaveLength(3);
  });
  it("loads an extra for the watch page for someone who can see its library, and not for anyone else", async () => {
    const { film, server, lib } = await movie();
    await syncTitleExtras(film.id, (await findExtras(provider({}), [file("w", "Teaser-trailer.mp4")])).found);
    const [extra] = await extrasOf(film.id);
    const member = await makeAccount(db, "viewer");
    await joinServer(db, server.id, member.accountId);
    const actor = { serverId: server.id, accountId: member.accountId, isAdmin: false };
    expect(await loadExtraForWatch(db, actor, extra.id)).toMatchObject({ extra: { id: extra.id, name: "Teaser" }, movie: { id: film.id } });
    const other = await movie();
    expect(await loadExtraForWatch(db, { ...actor, serverId: other.server.id }, extra.id)).toBeNull(); // another server's actor
    await db.update(libraries).set({ access: "restricted" }).where(eq(libraries.id, lib.id));
    expect(await loadExtraForWatch(db, actor, extra.id)).toBeNull();
    expect(await loadExtraForWatch(db, { ...actor, isAdmin: true }, extra.id)).not.toBeNull();
    expect(await loadExtraForWatch(db, actor, film.id)).toBeNull(); // a movie id isn't an extra id
  });
  it("is owned by its movie for access, and plays through the play manifest without ever resuming", async () => {
    const { film, server, owner } = await movie();
    await syncTitleExtras(film.id, (await findExtras(provider({}), [file("x", "Teaser-trailer.mp4")])).found);
    await db.update(mediaFiles).set({ durationSeconds: 75, probeStatus: "ok" }).where(and(eq(mediaFiles.ownerKind, "extra"), eq(mediaFiles.boxFileId, "x")));
    const [extra] = await extrasOf(film.id);
    expect(await resolveOwner("extra", extra.id)).toMatchObject({ serverId: server.id, titleKind: "movie", ratingAges: { ANY: 0 } });
    expect(await resolveOwner("extra", film.id)).toBeNull(); // a movie id isn't an extra id
    const r = await buildPlayManifest("extra", extra.id, owner.viewer.id, server.id);
    expect(r.ok && [r.manifest.ownerKind, r.manifest.durationSeconds, r.manifest.resumeSeconds, r.manifest.segments.map((s) => s.url)]).toEqual(["extra", 75, 0, ["https://box/x"]]);
  });
});

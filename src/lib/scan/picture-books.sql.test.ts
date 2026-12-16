/** Picture books through the database: a book folder's "Pages" are stored on the book, and their chapters never come from Audible. */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

const h = vi.hoisted(() => ({
  testDb: null as unknown as { db: import("@/lib/playlists/test-db").TestDb },
  audnexusAsked: 0,
}));
vi.mock("@/lib/db/client", async () => {
  const { createTestDb } = await import("@/lib/playlists/test-db");
  h.testDb = await createTestDb();
  return { db: h.testDb.db };
});
vi.mock("@/lib/audible/client", async (orig) => ({
  ...(await orig<typeof import("@/lib/audible/client")>()),
  getAudnexusChapters: async () => {
    h.audnexusAsked++;
    return { chapters: [{ title: "Audible 1", startSeconds: 0, lengthSeconds: 50 }, { title: "Audible 2", startSeconds: 50, lengthSeconds: 50 }], runtimeMs: 100_000, introMs: 0, outroMs: 0 };
  },
}));

import { mediaFiles, titles } from "@/lib/db/schema";
import { makeAccount, makeLibrary, makeServer, type TestDb } from "@/lib/playlists/test-db";
import { resolveAudiobookChapters, syncAudiobookTopFolder } from "@/lib/scan/audiobooks";
import type { StorageEntry, StorageProvider } from "@/lib/storage/provider";

let db: TestDb;
beforeAll(() => {
  db = h.testDb.db;
});

let n = 0;
function folderTree(withPages: boolean, sameAs?: StorageEntry) {
  const id = sameAs?.id ?? `pb${++n}`;
  const book: StorageEntry = { id, name: "The Gruffalo (1999)", kind: "folder" };
  const listing: Record<string, StorageEntry[]> = {
    [id]: [
      { id: `${id}/audio`, name: "The Gruffalo.m4b", kind: "file", sizeBytes: 5000 },
      ...(withPages ? [{ id: `${id}/pages`, name: "Pages", kind: "folder" as const }] : []),
    ],
    [`${id}/pages`]: [
      { id: `${id}/p10`, name: "10.jpg", kind: "file", sizeBytes: 700 },
      { id: `${id}/p2`, name: "2.jpg", kind: "file", sizeBytes: 500 },
    ],
  };
  const provider = { listFolder: async (folderId: string) => listing[folderId] ?? [] } as unknown as StorageProvider;
  return { book, provider };
}

async function sync(provider: StorageProvider, libraryId: string, book: StorageEntry) {
  return syncAudiobookTopFolder(provider, libraryId, book, { afterSub: null, errors: [], budgetExhausted: () => false, onUnitDone: async () => true });
}

describe("picture books", () => {
  it("stores the Pages folder's images on the book, in order, and clears them when the folder goes", async () => {
    const owner = await makeAccount(db, "o");
    const server = await makeServer(db, owner.accountId);
    const lib = await makeLibrary(db, server.id, "audiobooks", "everyone");
    const { book, provider } = folderTree(true);
    await sync(provider, lib.id, book);
    const [row] = await db.select().from(titles).where(eq(titles.boxFolderId, book.id));
    expect(row.bookPages).toEqual([
      { fileId: `${book.id}/p2`, name: "2.jpg", sizeBytes: 500 },
      { fileId: `${book.id}/p10`, name: "10.jpg", sizeBytes: 700 },
    ]);

    const again = folderTree(false, book);
    await sync(again.provider, lib.id, book);
    const [after] = await db.select().from(titles).where(eq(titles.boxFolderId, book.id));
    expect(after.bookPages).toBeNull();
  });

  it("never takes a picture book's chapters from Audible, and drops them when a book becomes one", async () => {
    const owner = await makeAccount(db, "o");
    const server = await makeServer(db, owner.accountId);
    const lib = await makeLibrary(db, server.id, "audiobooks", "everyone");
    const { book, provider } = folderTree(false);
    await sync(provider, lib.id, book);
    const [row] = await db.select().from(titles).where(eq(titles.boxFolderId, book.id));
    await db.update(titles).set({ asin: "B000TEST01" }).where(eq(titles.id, row.id));
    await db.update(mediaFiles).set({ durationMs: 100_000, durationSeconds: 100 }).where(eq(mediaFiles.ownerId, row.id));

    // A plain book: Audible's chapters.
    h.audnexusAsked = 0;
    await resolveAudiobookChapters(row.id, "us");
    expect((await db.select().from(titles).where(eq(titles.id, row.id)))[0].chaptersSource).toBe("audnexus");

    // Pages added: Audible's chapters go, and are not asked for again.
    const withPages = folderTree(true, book);
    await sync(withPages.provider, lib.id, book);
    const [cleared] = await db.select().from(titles).where(eq(titles.id, row.id));
    expect(cleared.chapters).toBeNull();
    h.audnexusAsked = 0;
    await resolveAudiobookChapters(row.id, "us");
    const [resolved] = await db.select().from(titles).where(eq(titles.id, row.id));
    expect(h.audnexusAsked).toBe(0);
    expect(resolved.chaptersSource).not.toBe("audnexus");
  });
});

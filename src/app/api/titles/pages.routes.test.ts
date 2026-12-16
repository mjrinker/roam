/** GET /api/titles/[id]/pages/[page]: a picture book's page images, behind the same gate as playing the book. */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

const h = vi.hoisted(() => ({
  testDb: null as unknown as { db: import("@/lib/playlists/test-db").TestDb },
  resolution: null as unknown,
  withinLimit: true,
  asked: [] as string[],
}));
vi.mock("@/lib/db/client", async () => {
  const { createTestDb } = await import("@/lib/playlists/test-db");
  h.testDb = await createTestDb();
  return { db: h.testDb.db };
});
vi.mock("@/lib/auth/viewer", () => ({ getCurrentViewer: async () => h.resolution }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => h.withinLimit }));
vi.mock("@/lib/storage/server-storage", () => ({
  createStorageForServer: () => ({
    getFreshDownloadUrl: async (fileId: string) => {
      h.asked.push(fileId);
      return { url: `https://dl.boxcloud.com/d/${fileId}`, expiresAt: new Date(Date.now() + 60_000) };
    },
    fetchPreview: async () => null,
    fetchThumbnail: async () => null,
  }),
}));

import { profiles, titles, viewers } from "@/lib/db/schema";
import { joinServer, makeAccount, makeLibrary, makeServer, makeTitle, type TestDb } from "@/lib/playlists/test-db";
import { GET } from "./[id]/pages/[page]/route";

let db: TestDb;
beforeAll(() => {
  db = h.testDb.db;
});
beforeEach(() => {
  h.resolution = null;
  h.withinLimit = true;
  h.asked = [];
});

const get = (id: string, page: string) => GET(new Request("http://x/api/titles/x/pages/0"), { params: Promise.resolve({ id, page }) } as never);

async function signInAs(accountId: string, viewerId: string) {
  const [account] = await db.select().from(profiles).where(eq(profiles.id, accountId));
  const all = await db.select().from(viewers).where(eq(viewers.accountId, accountId));
  h.resolution = { account, viewer: all.find((v) => v.id === viewerId), viewers: all };
}

const PAGES = [
  { fileId: "p0", name: "001.jpg", sizeBytes: 200_000 },
  { fileId: "p1", name: "002.jpg", sizeBytes: 300_000 },
];

async function world(access: "everyone" | "restricted" = "everyone") {
  const admin = await makeAccount(db, "admin");
  const server = await makeServer(db, admin.accountId);
  const member = await makeAccount(db, "member");
  await joinServer(db, server.id, member.accountId);
  const library = await makeLibrary(db, server.id, "audiobooks", access);
  const book = await makeTitle(db, library.id, { kind: "audiobook", boxFolderId: `file:${Math.random()}`, ratingAges: { ANY: 0 } });
  await db.update(titles).set({ bookPages: PAGES }).where(eq(titles.id, book.id));
  return { admin, server, member, library, book };
}

describe("picture book pages", () => {
  it("sends a member to the page's own image, never cached", async () => {
    const w = await world();
    await signInAs(w.member.accountId, w.member.viewer.id);
    const res = await get(w.book.id, "1");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://dl.boxcloud.com/d/p1");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(h.asked).toEqual(["p1"]);
  });

  it("is the same not-found for a page past the end, a malformed page, a stranger, a hidden library, and a book without pages", async () => {
    const w = await world();
    await signInAs(w.member.accountId, w.member.viewer.id);
    expect((await get(w.book.id, "2")).status).toBe(404);
    expect((await get(w.book.id, "-1")).status).toBe(404);
    expect((await get(w.book.id, "x")).status).toBe(404);
    expect((await get("not-a-uuid", "0")).status).toBe(404);

    const stranger = await makeAccount(db, "stranger");
    await signInAs(stranger.accountId, stranger.viewer.id);
    expect((await get(w.book.id, "0")).status).toBe(404);

    const hidden = await world("restricted");
    await signInAs(hidden.member.accountId, hidden.member.viewer.id);
    expect((await get(hidden.book.id, "0")).status).toBe(404);

    await signInAs(w.member.accountId, w.member.viewer.id);
    const plain = await makeTitle(db, w.library.id, { kind: "audiobook", boxFolderId: `file:${Math.random()}`, ratingAges: { ANY: 0 } });
    expect((await get(plain.id, "0")).status).toBe(404);
    expect(h.asked).toEqual([]);
  });

  it("backs off when the account has asked for too many", async () => {
    const w = await world();
    await signInAs(w.member.accountId, w.member.viewer.id);
    h.withinLimit = false;
    expect((await get(w.book.id, "0")).status).toBe(429);
  });
});

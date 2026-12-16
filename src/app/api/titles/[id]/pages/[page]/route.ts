import { NextResponse } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { authorizeOwner } from "@/lib/auth/resolve-server";
import { db } from "@/lib/db/client";
import { titles } from "@/lib/db/schema";
import { notFound, previewResponse, spendServerBudget } from "@/lib/photos/serve";
import { checkRateLimit } from "@/lib/rate-limit";

export const maxDuration = 30;

const tooMany = () =>
  NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": "10" } });

/**
 * One page of a picture book (an image in the book folder's "Pages" folder), counted from 0. It goes through the same gate as playing the
 * book: library access and the profile's age limit. Every failure is the same not-found, so this never confirms that a book exists.
 */
export async function GET(_request: Request, ctx: RouteContext<"/api/titles/[id]/pages/[page]">) {
  const { id, page } = await ctx.params;
  if (!z.string().uuid().safeParse(id).success || !/^\d{1,5}$/.test(page)) return notFound();

  const auth = await authorizeOwner("title", id, { titleKinds: ["audiobook"] });
  if (!auth.ok) return notFound();

  const [book] = await db.select({ pages: titles.bookPages }).from(titles).where(eq(titles.id, id)).limit(1);
  const entry = book?.pages?.[Number(page)];
  if (!entry) return notFound();

  // Every page is a live call to the storage account that also serves playback and scans: the account's own budget, and the server's.
  if (!(await checkRateLimit(auth.member.profile.id, "book_page", 600, 60))) return tooMany();
  if (!(await spendServerBudget(auth.serverId))) return tooMany();

  const ext = entry.name.slice(entry.name.lastIndexOf(".") + 1).toLowerCase();
  return previewResponse({ serverId: auth.serverId, profileId: auth.member.profile.id, fileId: entry.fileId, sizeBytes: entry.sizeBytes, container: ext });
}

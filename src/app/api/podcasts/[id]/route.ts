import { NextResponse } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { getCurrentServerAdmin } from "@/lib/auth/guards";
import { db } from "@/lib/db/client";
import { libraries, podcasts } from "@/lib/db/schema";
import { removeFeed } from "@/lib/podcasts/feeds";

const notFound = () => NextResponse.json({ error: "Not found" }, { status: 404 });

/** Admin only: stop following a podcast feed (its podcast and everything in it go). A folder podcast is removed from the storage instead. */
export async function DELETE(_request: Request, ctx: RouteContext<"/api/podcasts/[id]">) {
  const { id } = await ctx.params;
  if (!z.string().uuid().safeParse(id).success) return notFound();
  const [row] = await db.select({ serverId: libraries.serverId, source: podcasts.source }).from(podcasts).innerJoin(libraries, eq(libraries.id, podcasts.libraryId)).where(eq(podcasts.id, id));
  if (!row || !(await getCurrentServerAdmin(row.serverId))) return notFound();
  if (row.source !== "feed") return NextResponse.json({ error: "Only a podcast added by its feed can be removed here; a folder podcast goes when its folder leaves the storage." }, { status: 400 });
  await removeFeed(id);
  return NextResponse.json({ ok: true });
}

import { NextResponse } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { artworkImages, podcasts } from "@/lib/db/schema";
import { podcastMember } from "@/lib/podcasts/access";
import { checkRateLimit } from "@/lib/rate-limit";

const ALLOWED_TYPES = new Set(["image/jpeg", "image/png"]);
const notFound = () => NextResponse.json({ error: "Not found" }, { status: 404 });

/**
 * A podcast's own picture (the one in its folder), for those who may see the podcast. Every failure is the same 404, so this never
 * confirms that something exists; responses are private to the signed-in browser.
 */
export async function GET(request: Request, ctx: RouteContext<"/api/podcasts/[id]/artwork">) {
  const { id } = await ctx.params;
  if (!z.string().uuid().safeParse(id).success) return notFound();
  const who = await podcastMember(id);
  if (!who) return notFound();
  if (!(await checkRateLimit(who.member.profile.id, "podcast_artwork", 600, 60))) return NextResponse.json({ error: "Too many requests" }, { status: 429 });

  const [art] = await db
    .select({ contentType: artworkImages.contentType, bytes: artworkImages.bytes, readAt: podcasts.artworkReadAt })
    .from(podcasts)
    .innerJoin(artworkImages, eq(artworkImages.hash, podcasts.artworkImageHash))
    .where(eq(podcasts.id, id))
    .limit(1);
  if (!art || !ALLOWED_TYPES.has(art.contentType)) return notFound();

  const bytes = new Uint8Array(art.bytes);
  const etag = `"${art.readAt?.getTime() ?? 0}-${bytes.length}"`;
  const headers = { "Cache-Control": "private, max-age=300, must-revalidate", Vary: "Cookie", ETag: etag, "X-Content-Type-Options": "nosniff" };
  if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
  return new Response(bytes, { headers: { ...headers, "Content-Type": art.contentType, "Content-Length": String(bytes.length) } });
}

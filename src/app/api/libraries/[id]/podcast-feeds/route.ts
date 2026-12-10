import { NextResponse } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { getCurrentServerAdmin } from "@/lib/auth/guards";
import { resolveServerIdForLibrary } from "@/lib/auth/resolve-server";
import { db } from "@/lib/db/client";
import { libraries } from "@/lib/db/schema";
import { isPodcastLibraryKind } from "@/lib/libraries/profile";
import { addFeed, FeedError } from "@/lib/podcasts/feeds";
import { checkRateLimit } from "@/lib/rate-limit";

const notFound = () => NextResponse.json({ error: "Not found" }, { status: 404 });
const body = z.object({ url: z.string().trim().min(1).max(2000) }).strict();

/**
 * Admin only: follow a podcast's feed in a podcast library. The feed is read at once (only from the public internet, see
 * lib/podcasts/safe-fetch) and its podcast and episodes added; they play from the publisher. Anyone else gets a 404.
 */
export async function POST(request: Request, ctx: RouteContext<"/api/libraries/[id]/podcast-feeds">) {
  const { id } = await ctx.params;
  if (!z.string().uuid().safeParse(id).success) return notFound();
  const serverId = await resolveServerIdForLibrary(id);
  const admin = serverId ? await getCurrentServerAdmin(serverId) : null;
  if (!admin) return notFound();
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Paste the podcast's feed address." }, { status: 400 });
  const [library] = await db.select({ kind: libraries.kind }).from(libraries).where(eq(libraries.id, id));
  if (!library) return notFound();
  if (!isPodcastLibraryKind(library.kind)) return NextResponse.json({ error: "Feeds can only be added to a podcast library." }, { status: 400 });
  if (!(await checkRateLimit(admin.profile.id, "podcast_feed_add", 20, 3600))) return NextResponse.json({ error: "Too many feeds added at once. Try again later." }, { status: 429 });
  try {
    const added = await addFeed(id, parsed.data.url);
    return NextResponse.json(added);
  } catch (err) {
    if (err instanceof FeedError) return NextResponse.json({ error: err.message }, { status: 400 });
    throw err;
  }
}

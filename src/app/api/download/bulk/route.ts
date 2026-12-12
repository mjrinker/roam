import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentViewer } from "@/lib/auth/viewer";
import { bulkDownloadOptions, bulkDownloadOptionsFor, MAX_BULK_TITLES } from "@/lib/offline/bulk";
import { checkRateLimit } from "@/lib/rate-limit";

const bodySchema = z.union([
  z.object({ titleIds: z.array(z.string().uuid()).min(1).max(MAX_BULK_TITLES) }),
  // A playlist's items, in its order.
  z.object({ owners: z.array(z.object({ kind: z.enum(["title", "episode"]), id: z.string().uuid() })).min(1).max(MAX_BULK_TITLES) }),
]);

/**
 * The download choices for a selection (movies, shows, audiobooks), each checked against the same gate as playing it. A show
 * stands for everything in it. Anything not allowed is simply counted in `skipped`.
 */
export async function POST(request: Request) {
  const resolved = await getCurrentViewer();
  if (!resolved?.viewer) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Send titleIds (up to 300 title ids) or owners (up to 300 playlist items)." }, { status: 400 });
  if (!(await checkRateLimit(resolved.account.id, "download_bulk", 20, 60))) return NextResponse.json({ error: "Too many requests: try again in a minute." }, { status: 429 });
  const result = "owners" in parsed.data ? await bulkDownloadOptionsFor(parsed.data.owners) : await bulkDownloadOptions(parsed.data.titleIds);
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}

/** A profile's choices for one podcast: the speed its episodes play at, and whether they are listed oldest first. */
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { viewerPodcastPrefs } from "@/lib/db/schema";
import { isValidSpeed } from "@/lib/player/speed";

/** The speed this profile plays a podcast at, or null for the library's (also null when the stored value isn't an allowed speed). */
export async function viewerPodcastSpeed(viewerId: string, podcastId: string): Promise<number | null> {
  const [row] = await db
    .select({ speed: viewerPodcastPrefs.speed })
    .from(viewerPodcastPrefs)
    .where(and(eq(viewerPodcastPrefs.viewerId, viewerId), eq(viewerPodcastPrefs.podcastId, podcastId)))
    .limit(1);
  return row?.speed != null && isValidSpeed(row.speed) ? row.speed : null;
}

/** Saves what is given (speed null: back to the library's), leaving the rest as it was. */
export async function savePodcastPrefs(viewerId: string, podcastId: string, change: { speed?: number | null; oldestFirst?: boolean }): Promise<void> {
  const now = new Date();
  await db
    .insert(viewerPodcastPrefs)
    .values({ viewerId, podcastId, speed: change.speed ?? null, oldestFirst: change.oldestFirst ?? false, updatedAt: now })
    .onConflictDoUpdate({
      target: [viewerPodcastPrefs.viewerId, viewerPodcastPrefs.podcastId],
      set: { ...(change.speed !== undefined ? { speed: change.speed } : {}), ...(change.oldestFirst !== undefined ? { oldestFirst: change.oldestFirst } : {}), updatedAt: now },
    });
}

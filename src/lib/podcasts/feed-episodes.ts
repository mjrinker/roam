/**
 * A feed's episodes kept as titles of a podcast (a feed podcast's, or a folder podcast's that follows its feed): each a title (kind
 * 'audiobook', the library's rating) with one media file whose remote_url is the audio's address and whose box_file_id is "rss:<key>", so
 * nothing that reads the storage ever opens it.
 */
import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { libraries, mediaFiles, titles } from "@/lib/db/schema";
import { naturalSortKey } from "@/lib/libraries/sort-key";
import type { FeedEpisode, ParsedFeed } from "./feed";

/** A followed feed is read again this often. */
export const FEED_POLL_MS = 6 * 3600_000;
/** An episode the feed gives no length for is assumed to be this many bits a second, to work out one from its size. */
const ASSUMED_BITRATE = 128_000;

/** The key an episode is known by in the storage-shaped columns: stable for as long as the feed keeps the item's guid. */
export const episodeKey = (podcastId: string, guid: string) => `feed:${podcastId}:${createHash("sha1").update(guid).digest("hex")}`;
const fileKey = (guid: string) => `rss:${createHash("sha1").update(guid).digest("hex")}`;

/** How long an item is: the feed's length, else its size at an assumed bitrate, else unknown (then it isn't listed). */
export function lengthOf(item: Pick<FeedEpisode, "durationSeconds" | "sizeBytes">): number | null {
  if (item.durationSeconds) return item.durationSeconds;
  if (item.sizeBytes && item.sizeBytes > 0) return Math.round((item.sizeBytes * 8) / ASSUMED_BITRATE) || null;
  return null;
}

const fileNameOf = (url: string) => {
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "") || "episode";
  } catch {
    return "episode";
  }
};

/** Brings a feed podcast's episodes into step with its feed: new ones added, changed ones updated. Returns how many it has from the feed. */
export async function syncFeedEpisodes(podcastId: string, libraryId: string, feed: ParsedFeed): Promise<number> {
  const [library] = await db.select({ ratingAges: libraries.ratingAges }).from(libraries).where(eq(libraries.id, libraryId));
  const playable = feed.episodes.filter((e) => e.audioUrl && lengthOf(e));
  for (const item of playable) {
    const seconds = lengthOf(item)!;
    await db.transaction(async (tx) => {
      const [title] = await tx
        .insert(titles)
        .values({
          libraryId,
          kind: "audiobook",
          name: item.title,
          boxFolderId: episodeKey(podcastId, item.guid),
          podcastId,
          overview: item.description,
          posterUrl: item.imageUrl,
          releasedAt: item.publishedAt,
          releasedAtSource: item.publishedAt ? "feed" : null,
          sortKey: naturalSortKey(item.title),
          nameSource: "online",
          ratingAges: library?.ratingAges ?? null,
          // Nothing to read from the storage: its tags are the feed's.
          tagsAttemptedAt: new Date(),
          runtimeSeconds: seconds,
        })
        .onConflictDoUpdate({
          target: titles.boxFolderId,
          setWhere: sql`${titles.libraryId} = excluded.library_id`,
          set: { name: sql`excluded.name`, overview: sql`excluded.overview`, posterUrl: sql`excluded.poster_url`, releasedAt: sql`excluded.released_at`, releasedAtSource: sql`excluded.released_at_source`, sortKey: sql`excluded.sort_key`, ratingAges: library?.ratingAges ?? null, runtimeSeconds: seconds, updatedAt: new Date() },
        })
        .returning({ id: titles.id });
      if (!title) return; // the key belongs to another library: never touched
      const key = fileKey(item.guid);
      await tx.delete(mediaFiles).where(and(eq(mediaFiles.ownerKind, "title"), eq(mediaFiles.ownerId, title.id), sql`${mediaFiles.boxFileId} <> ${key}`));
      await tx
        .insert(mediaFiles)
        .values({ ownerKind: "title", ownerId: title.id, partIndex: 0, boxFileId: key, remoteUrl: item.audioUrl, filename: fileNameOf(item.audioUrl!), sizeBytes: item.sizeBytes, container: fileNameOf(item.audioUrl!).split(".").pop()?.toLowerCase().slice(0, 8) ?? null, durationSeconds: seconds, durationMs: seconds * 1000, probeStatus: "ok" })
        .onConflictDoUpdate({ target: [mediaFiles.ownerKind, mediaFiles.ownerId, mediaFiles.boxFileId], set: { remoteUrl: item.audioUrl, durationSeconds: seconds, durationMs: seconds * 1000 } });
    });
  }
  return playable.length;
}


/**
 * A podcast's own picture: an image in its folder ("cover.jpg", "folder.png", "podcast.jpg", "artwork.jpg", "poster.jpg"). It wins over a
 * picture from the Apple Podcasts directory or the feed, and over the episodes' own covers. Read when the scan walks the podcast's top
 * folder; fetched again only when the file changes, and cleared when it is taken away.
 */
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { artworkImages, podcasts } from "@/lib/db/schema";
import { deleteOrphanImages, imageHash } from "@/lib/scan/artwork-store";
import { extOf, posterFile } from "@/lib/scan/poster-names";
import { StorageReauthRequiredError } from "@/lib/storage/reauth";
import type { StorageEntry, StorageProvider } from "@/lib/storage/provider";
import { placeEpisode } from "./placement";
import { lockPodcastLibrary } from "./organize";

export const PODCAST_ART_NAMES = ["cover", "folder", "podcast", "artwork", "poster"];
const MAX_ART_BYTES = 5 * 1024 * 1024;

/** The URL a podcast's folder picture is served from; `v` changes when the picture does. */
export const podcastArtworkUrl = (podcastId: string, version: Date) => `/api/podcasts/${podcastId}/artwork?v=${version.getTime()}`;

/**
 * Brings a podcast folder's picture into step with its listing. `folderKey` is the folder's path in the library (the podcast's source key),
 * `entries` what the folder holds directly. The podcast is created if the scan hasn't grouped its episodes yet.
 */
export async function syncPodcastFolderArt(provider: Pick<StorageProvider, "fetchByteRange">, libraryId: string, folderKey: string, entries: StorageEntry[]): Promise<void> {
  const picture = posterFile(entries, PODCAST_ART_NAMES);
  const place = placeEpisode(folderKey, null);
  const [current] = await db
    .select({ id: podcasts.id, hash: podcasts.artworkImageHash, readAt: podcasts.artworkReadAt, source: podcasts.artworkSource })
    .from(podcasts)
    .where(and(eq(podcasts.libraryId, libraryId), eq(podcasts.source, "folder"), eq(podcasts.sourceKey, place.key)))
    .limit(1);

  if (!picture) {
    // Taken away: the podcast falls back to the directory's picture (put back by the next match) or its episodes'.
    if (current?.source === "folder") {
      await db.transaction(async (tx) => {
        await tx.update(podcasts).set({ artworkUrl: null, artworkSource: null, artworkImageHash: null, artworkReadAt: null, matchStatus: "pending", matchAttempts: 0 }).where(eq(podcasts.id, current.id));
        if (current.hash) await deleteOrphanImages(tx, [current.hash]);
      });
    }
    return;
  }
  if (current?.source === "folder" && current.readAt && picture.modifiedAt && current.readAt >= picture.modifiedAt) return; // the same picture
  const size = picture.sizeBytes ?? MAX_ART_BYTES;
  if (size <= 0 || size > MAX_ART_BYTES) return;
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await provider.fetchByteRange(picture.id, 0, size - 1));
  } catch (err) {
    if (err instanceof StorageReauthRequiredError) throw err;
    console.error(`podcast picture ${folderKey}:`, err);
    return;
  }
  const contentType = extOf(picture.name) === "png" ? ("image/png" as const) : ("image/jpeg" as const);
  const hash = imageHash(bytes);
  const now = new Date();
  await db.transaction(async (tx) => {
    await lockPodcastLibrary(tx, libraryId);
    await tx.insert(artworkImages).values({ hash, contentType, bytes: Buffer.from(bytes) }).onConflictDoNothing();
    const [row] = await tx
      .insert(podcasts)
      .values({ libraryId, source: "folder", sourceKey: place.key, name: place.name, sortKey: place.sortKey })
      .onConflictDoUpdate({ target: [podcasts.libraryId, podcasts.source, podcasts.sourceKey], set: { sourceKey: sql`excluded.source_key` } })
      .returning({ id: podcasts.id, hash: podcasts.artworkImageHash });
    await tx
      .update(podcasts)
      .set({ artworkImageHash: hash, artworkUrl: podcastArtworkUrl(row.id, now), artworkSource: "folder", artworkReadAt: now })
      .where(eq(podcasts.id, row.id));
    if (row.hash && row.hash !== hash) await deleteOrphanImages(tx, [row.hash]);
  });
}

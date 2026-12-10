/**
 * Podcasts a library follows by their feed (source 'feed'): no files in the storage, their episodes play from the publisher. Adding one
 * reads the feed at once; scans read each again when it is due. Episodes are kept when they drop off the end of a feed (many feeds list
 * only their latest), so a listener's place in one is never lost.
 *
 * An episode is a title like any other (kind 'audiobook', the library's rating) with one media file whose remote_url is the audio's
 * address and whose box_file_id is "rss:<key>": nothing that reads the storage ever opens it (tags, grouping by folder, cleanup).
 */
import { createHash } from "node:crypto";
import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { libraries, mediaFiles, podcasts, titles } from "@/lib/db/schema";
import { artistSortKey } from "@/lib/music/placement";
import { naturalSortKey } from "@/lib/libraries/sort-key";
import { parseFeed, type FeedEpisode, type ParsedFeed } from "./feed";
import { fetchPublicText, UnsafeAddressError } from "./safe-fetch";

/** A followed feed is read again this often. */
export const FEED_POLL_MS = 6 * 3600_000;
const PER_PASS = 10;
/** An episode the feed gives no length for is assumed to be this many bits a second, to work out one from its size. */
const ASSUMED_BITRATE = 128_000;

export type ReadFeed = (url: string) => Promise<{ feed: ParsedFeed | null; finalUrl: string }>;
const defaultReadFeed: ReadFeed = async (url) => {
  const { text, finalUrl } = await fetchPublicText(url);
  return { feed: parseFeed(text), finalUrl };
};

/** The key an episode is known by in the storage-shaped columns: stable for as long as the feed keeps the item's guid. */
const episodeKey = (podcastId: string, guid: string) => `feed:${podcastId}:${createHash("sha1").update(guid).digest("hex")}`;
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

export class FeedError extends Error {}

/** Follows a feed in a podcast library: reads it now and adds its podcast and episodes. Returns the podcast's id. */
export async function addFeed(libraryId: string, rawUrl: string, readFeed: ReadFeed = defaultReadFeed): Promise<{ podcastId: string; episodes: number }> {
  let read: Awaited<ReturnType<ReadFeed>>;
  try {
    read = await readFeed(rawUrl.trim());
  } catch (err) {
    throw new FeedError(err instanceof UnsafeAddressError ? err.message : `Couldn't read that feed (${(err as Error).message}).`);
  }
  const { feed, finalUrl } = read;
  if (!feed) throw new FeedError("That address isn't a podcast feed.");
  const name = (feed.title ?? new URL(finalUrl).hostname).slice(0, 300);
  const [row] = await db
    .insert(podcasts)
    .values({
      libraryId,
      source: "feed",
      sourceKey: finalUrl,
      name,
      sortKey: artistSortKey(name),
      author: feed.author,
      description: feed.description,
      artworkUrl: feed.imageUrl,
      artworkSource: feed.imageUrl ? "feed" : null,
      websiteUrl: feed.websiteUrl,
      feedUrl: finalUrl,
      matchStatus: "unmatched", // a feed says what it is: it is never looked up in the directory
      fetchedAt: new Date(),
    })
    .onConflictDoUpdate({ target: [podcasts.libraryId, podcasts.source, podcasts.sourceKey], set: { name, fetchedAt: new Date(), fetchError: null } })
    .returning({ id: podcasts.id });
  const episodes = await syncFeedEpisodes(row.id, libraryId, feed);
  return { podcastId: row.id, episodes };
}

/** Reads again the feeds of a library that are due. Returns true when more are due than one pass reads. */
export async function refreshFeeds(libraryId: string, deadline: number, errors: string[], deps: { readFeed?: ReadFeed; now?: () => Date } = {}): Promise<boolean> {
  const readFeed = deps.readFeed ?? defaultReadFeed;
  const now = deps.now?.() ?? new Date();
  const due = await db
    .select({ id: podcasts.id, name: podcasts.name, feedUrl: podcasts.feedUrl, artworkSource: podcasts.artworkSource })
    .from(podcasts)
    .where(and(eq(podcasts.libraryId, libraryId), eq(podcasts.source, "feed"), or(isNull(podcasts.fetchedAt), lt(podcasts.fetchedAt, new Date(now.getTime() - FEED_POLL_MS)))))
    .limit(PER_PASS + 1);
  for (const p of due.slice(0, PER_PASS)) {
    if (Date.now() > deadline) return true;
    try {
      const { feed } = await readFeed(p.feedUrl!);
      if (!feed) throw new Error("not a podcast feed any more");
      await db
        .update(podcasts)
        .set({ fetchedAt: now, fetchError: null, author: feed.author, description: feed.description, websiteUrl: feed.websiteUrl, ...(p.artworkSource !== "folder" && feed.imageUrl ? { artworkUrl: feed.imageUrl, artworkSource: "feed" as const } : {}) })
        .where(eq(podcasts.id, p.id));
      await syncFeedEpisodes(p.id, libraryId, feed);
    } catch (err) {
      const message = (err as Error).message.slice(0, 300);
      await db.update(podcasts).set({ fetchedAt: now, fetchError: message }).where(eq(podcasts.id, p.id));
      errors.push(`podcast feed ${p.name}: ${message}`);
    }
  }
  return due.length > PER_PASS;
}

/** Stops following a feed: its podcast, its episodes and their records go (places in them too, with the titles). */
export async function removeFeed(podcastId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [p] = await tx.select({ id: podcasts.id, source: podcasts.source }).from(podcasts).where(eq(podcasts.id, podcastId));
    if (!p || p.source !== "feed") return false;
    const eps = await tx.select({ id: titles.id }).from(titles).where(eq(titles.podcastId, podcastId));
    const ids = eps.map((e) => e.id);
    if (ids.length > 0) {
      await tx.delete(mediaFiles).where(and(eq(mediaFiles.ownerKind, "title"), inArray(mediaFiles.ownerId, ids)));
      await tx.delete(titles).where(inArray(titles.id, ids));
    }
    await tx.delete(podcasts).where(eq(podcasts.id, podcastId));
    return true;
  });
}

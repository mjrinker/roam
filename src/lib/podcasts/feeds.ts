/**
 * Podcasts a library follows by their feed (source 'feed'): no files in the storage, their episodes play from the publisher. Adding one
 * reads the feed at once; scans read each again when it is due. Episodes are kept when they drop off the end of a feed (many feeds list
 * only their latest), so a listener's place in one is never lost.
 *
 * A feed for a show the library already has as a folder (the same feed, or the same name) joins that podcast instead (see merge): its
 * files stay, and the feed's episodes it has no file for are listed with them.
 */
import { and, eq, inArray, isNull, like, lt, or, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { mediaFiles, podcasts, titles, viewerPodcastPrefs } from "@/lib/db/schema";
import { artistSortKey } from "@/lib/music/placement";
import { parseFeed, type ParsedFeed } from "./feed";
import { FEED_POLL_MS, lengthOf, syncFeedEpisodes } from "./feed-episodes";
import { applyFeedToFolderPodcast } from "./merge";
import { nameFit } from "./apple";
import { fetchPublicText, UnsafeAddressError } from "./safe-fetch";

export { FEED_POLL_MS, lengthOf, syncFeedEpisodes };

const PER_PASS = 10;

export type ReadFeed = (url: string) => Promise<{ feed: ParsedFeed | null; finalUrl: string }>;
const defaultReadFeed: ReadFeed = async (url) => {
  const { text, finalUrl } = await fetchPublicText(url);
  return { feed: parseFeed(text), finalUrl };
};

export class FeedError extends Error {}

/** Follows a feed in a podcast library: reads it now and adds its podcast and episodes. Returns the podcast's id. */
export async function addFeed(libraryId: string, rawUrl: string, readFeed: ReadFeed = defaultReadFeed): Promise<{ podcastId: string; episodes: number; joined?: string }> {
  let read: Awaited<ReturnType<ReadFeed>>;
  try {
    read = await readFeed(rawUrl.trim());
  } catch (err) {
    throw new FeedError(err instanceof UnsafeAddressError ? err.message : `Couldn't read that feed (${(err as Error).message}).`);
  }
  const { feed, finalUrl } = read;
  if (!feed) throw new FeedError("That address isn't a podcast feed.");
  const name = (feed.title ?? new URL(finalUrl).hostname).slice(0, 300);
  const folder = await folderPodcastFor(libraryId, [rawUrl.trim(), finalUrl], feed.title);
  if (folder) {
    await db
      .update(podcasts)
      .set({
        followsFeed: true,
        feedUrl: finalUrl,
        matchStatus: "matched",
        fetchedAt: new Date(),
        fetchError: null,
        description: sql`COALESCE(${podcasts.description}, ${feed.description})`,
        author: sql`COALESCE(${podcasts.author}, ${feed.author})`,
        websiteUrl: sql`COALESCE(${podcasts.websiteUrl}, ${feed.websiteUrl})`,
        ...(folder.artworkSource === null && feed.imageUrl ? { artworkUrl: feed.imageUrl, artworkSource: "feed" as const } : {}),
      })
      .where(eq(podcasts.id, folder.id));
    await applyFeedToFolderPodcast({ id: folder.id, libraryId, followsFeed: true }, feed);
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(titles).where(eq(titles.podcastId, folder.id));
    return { podcastId: folder.id, episodes: n, joined: folder.name };
  }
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

/** An address compared loosely: http and https, "www.", a trailing slash and the case of the host are the same feed. */
export const feedAddressKey = (url: string) => {
  try {
    const u = new URL(url.trim());
    return `${u.hostname.toLowerCase().replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}${u.search}`;
  } catch {
    return url.trim();
  }
};

/**
 * The folder podcast (not "Other episodes") a feed is for: one already using the same feed (found for it in the Apple directory), else the
 * one whose name fits the feed's title best (the same words, else all its words and a few more), if just one fits that well.
 */
async function folderPodcastFor(libraryId: string, addresses: string[], title: string | null) {
  const folders = await db
    .select({ id: podcasts.id, name: podcasts.name, feedUrl: podcasts.feedUrl, artworkSource: podcasts.artworkSource })
    .from(podcasts)
    .where(and(eq(podcasts.libraryId, libraryId), eq(podcasts.source, "folder"), sql`${podcasts.sourceKey} <> 'loose'`));
  const keys = new Set(addresses.map(feedAddressKey));
  const same = folders.find((f) => f.feedUrl && keys.has(feedAddressKey(f.feedUrl)));
  if (same || !title) return same ?? null;
  for (const fit of [2, 1]) {
    const hits = folders.filter((f) => nameFit(f.name, title) === fit || nameFit(title, f.name) === fit);
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) return null;
  }
  return null;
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
    const [p] = await tx.select({ id: podcasts.id, source: podcasts.source, followsFeed: podcasts.followsFeed }).from(podcasts).where(eq(podcasts.id, podcastId));
    if (!p) return false;
    if (p.source === "folder") {
      // A folder podcast stops listing its feed's episodes; its files, and the feed's dates for them, stay.
      if (!p.followsFeed) return false;
      const streams = await tx.select({ id: titles.id }).from(titles).where(and(eq(titles.podcastId, podcastId), like(titles.boxFolderId, "feed:%")));
      const ids = streams.map((e) => e.id);
      if (ids.length > 0) {
        await tx.delete(mediaFiles).where(and(eq(mediaFiles.ownerKind, "title"), inArray(mediaFiles.ownerId, ids)));
        await tx.delete(titles).where(inArray(titles.id, ids));
      }
      await tx.update(podcasts).set({ followsFeed: false }).where(eq(podcasts.id, podcastId));
      return true;
    }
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

/**
 * A folder podcast found (in the Apple directory) to be a show the library already follows by its feed takes that feed podcast in: its
 * episodes, and everyone's places and choices in them, become the folder podcast's, which then follows the feed. Returns whether it did.
 */
export async function absorbFeedPodcast(folderId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [folder] = await tx.select({ id: podcasts.id, libraryId: podcasts.libraryId, feedUrl: podcasts.feedUrl }).from(podcasts).where(eq(podcasts.id, folderId));
    if (!folder?.feedUrl) return false;
    const feeds = await tx.select({ id: podcasts.id, feedUrl: podcasts.feedUrl }).from(podcasts).where(and(eq(podcasts.libraryId, folder.libraryId), eq(podcasts.source, "feed")));
    const key = feedAddressKey(folder.feedUrl);
    const followed = feeds.find((f) => f.feedUrl && feedAddressKey(f.feedUrl) === key);
    if (!followed) return false;
    // Its episodes are re-keyed to the folder podcast, so the next reading of the feed finds them rather than adding them again.
    const oldPrefix = `feed:${followed.id}:`;
    await tx
      .update(titles)
      .set({ podcastId: folder.id, boxFolderId: sql`${`feed:${folder.id}:`} || substr(${titles.boxFolderId}, ${oldPrefix.length + 1})` })
      .where(and(eq(titles.podcastId, followed.id), like(titles.boxFolderId, `${oldPrefix}%`)));
    await tx.update(titles).set({ podcastId: folder.id }).where(eq(titles.podcastId, followed.id));
    await tx.update(podcasts).set({ followsFeed: true, feedUrl: followed.feedUrl, fetchedAt: null }).where(eq(podcasts.id, folder.id));
    // Each profile's speed and order for the feed podcast carry over, unless they chose for the folder podcast already.
    await tx.execute(sql`INSERT INTO ${viewerPodcastPrefs} (viewer_id, podcast_id, speed, oldest_first)
      SELECT viewer_id, ${folder.id}, speed, oldest_first FROM ${viewerPodcastPrefs} WHERE podcast_id = ${followed.id}
      ON CONFLICT DO NOTHING`);
    await tx.delete(podcasts).where(eq(podcasts.id, followed.id));
    return true;
  });
}


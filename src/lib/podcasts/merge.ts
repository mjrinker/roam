/**
 * A folder podcast's feed applied to it. Its files are found in the feed (by name, tags or audio file: see episode-match) to be dated and
 * described. When an admin added the feed to it (followsFeed), the feed's episodes it has no file for are listed with it too, played from
 * the publisher, so a show owned in part (bought episodes in the storage) and free in part (the public feed) is one podcast. A file always
 * wins: a feed episode a file turns out to be is dropped for the file, the place in it moved over.
 */
import { and, eq, inArray, like, ne, notExists, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/lib/db/client";
import { mediaFiles, titles, watchState } from "@/lib/db/schema";
import { withAppleEpisodes } from "./apple";
import { matchFeedItems } from "./episode-match";
import type { FeedEpisode, ParsedFeed } from "./feed";
import { episodeKey, syncFeedEpisodes } from "./feed-episodes";

/**
 * Dates (and, where the file had none, describes) a folder podcast's files from its feed. A file found by its name keeps that name; one
 * found by its tags' title or its audio file is called by the feed's title (until the file is renamed). One the feed doesn't have is
 * marked not found, for the admin page to list, unless it was found before (a feed drops old episodes). Returns the items found.
 */
export async function applyFeedToEpisodes(podcastId: string, feed: ParsedFeed): Promise<Set<FeedEpisode>> {
  const episodes = await db
    .select({ id: titles.id, name: titles.name, tagTitle: titles.tagTitle, fileName: mediaFiles.filename })
    .from(titles)
    .leftJoin(mediaFiles, and(eq(mediaFiles.ownerKind, "title"), eq(mediaFiles.ownerId, titles.id), eq(mediaFiles.partIndex, 0)))
    .where(and(eq(titles.podcastId, podcastId), eq(titles.kind, "audiobook"), like(titles.boxFolderId, "file:%")));
  const matched = matchFeedItems(episodes, feed.episodes);
  for (const e of episodes) {
    const m = matched.get(e.id);
    if (!m) {
      await db
        .update(titles)
        .set({ metadataStatus: "not_found" })
        .where(and(eq(titles.id, e.id), eq(titles.podcastId, podcastId), ne(titles.metadataStatus, "matched")));
      continue;
    }
    const { item, via } = m;
    const renamed = via !== "name" ? { name: item.title.slice(0, 300), nameSource: "online" as const } : {};
    await db
      .update(titles)
      .set({
        ...renamed,
        metadataStatus: "matched",
        ...(item.publishedAt ? { releasedAt: item.publishedAt, releasedAtSource: "feed" as const } : {}),
        overview: sql`COALESCE(${titles.overview}, ${item.description})`,
      })
      .where(and(eq(titles.id, e.id), eq(titles.podcastId, podcastId)));
  }
  return new Set([...matched.values()].map((m) => m.item));
}

/** Applies a feed (and Apple's list of the show's episodes, for dates the feed no longer has) to a folder podcast. */
export async function applyFeedToFolderPodcast(p: { id: string; libraryId: string; followsFeed: boolean }, feed: ParsedFeed, apple: FeedEpisode[] = []): Promise<void> {
  const found = await applyFeedToEpisodes(p.id, { ...feed, episodes: withAppleEpisodes(feed.episodes, apple) });
  if (!p.followsFeed) return;
  // Only the feed's own items are listed (Apple's are for dates): a file it has already is never listed twice.
  const owned = feed.episodes.filter((i) => found.has(i));
  await syncFeedEpisodes(p.id, p.libraryId, { ...feed, episodes: feed.episodes.filter((i) => !found.has(i)) });
  await dropStreamsFilesReplace(p.id, owned);
}

/** Feed episodes listed before their file arrived: each viewer's place moves to the file (unless they have one there), then they go. */
async function dropStreamsFilesReplace(podcastId: string, items: FeedEpisode[]): Promise<void> {
  if (items.length === 0) return;
  const keys = items.map((i) => episodeKey(podcastId, i.guid));
  const streams = await db.select({ id: titles.id, key: titles.boxFolderId }).from(titles).where(and(eq(titles.podcastId, podcastId), inArray(titles.boxFolderId, keys)));
  if (streams.length === 0) return;
  // Which file each stream is: the file found by the same item.
  const files = await db
    .select({ id: titles.id, name: titles.name, tagTitle: titles.tagTitle, fileName: mediaFiles.filename })
    .from(titles)
    .leftJoin(mediaFiles, and(eq(mediaFiles.ownerKind, "title"), eq(mediaFiles.ownerId, titles.id), eq(mediaFiles.partIndex, 0)))
    .where(and(eq(titles.podcastId, podcastId), like(titles.boxFolderId, "file:%")));
  const fileFor = new Map<string, string>();
  for (const [fileId, { item }] of matchFeedItems(files, items)) fileFor.set(episodeKey(podcastId, item.guid), fileId);
  await db.transaction(async (tx) => {
    for (const s of streams) {
      const fileId = fileFor.get(s.key);
      if (fileId) {
        const there = alias(watchState, "there");
        await tx
          .update(watchState)
          .set({ ownerId: fileId })
          .where(
            and(
              eq(watchState.ownerKind, "title"),
              eq(watchState.ownerId, s.id),
              notExists(tx.select({ one: sql`1` }).from(there).where(and(eq(there.viewerId, watchState.viewerId), eq(there.ownerKind, "title"), eq(there.ownerId, fileId))))
            )
          );
      }
      await tx.delete(watchState).where(and(eq(watchState.ownerKind, "title"), eq(watchState.ownerId, s.id)));
      await tx.delete(mediaFiles).where(and(eq(mediaFiles.ownerKind, "title"), eq(mediaFiles.ownerId, s.id)));
      await tx.delete(titles).where(eq(titles.id, s.id));
    }
  });
}

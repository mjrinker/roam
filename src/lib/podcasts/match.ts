/**
 * After a scan groups a library's episodes: each folder podcast is looked up in the Apple Podcasts directory (by name), and a matched one's
 * feed is read for its description and its episodes' dates and descriptions. What the folder says wins: its own picture, an episode's own
 * tags' description. A feed's date beats every other (the tags', the file name's, the storage's).
 */
import { and, eq, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { mediaFiles, podcasts, titles } from "@/lib/db/schema";
import { appleEpisodes, pickMatch, searchApplePodcasts, withAppleEpisodes, type AppleResult } from "./apple";
import { matchFeedItems } from "./episode-match";
import { parseFeed, type FeedEpisode, type ParsedFeed } from "./feed";
import { fetchPublicText } from "./safe-fetch";

const MAX_TRIES = 3;
const RETRY_AFTER_MS = 6 * 3600_000;
/** A matched podcast's feed is read again this often, for episodes added since. */
export const FEED_REFRESH_MS = 24 * 3600_000;
/** A podcast with episodes not yet looked for in its feed (new files, renamed ones) has it read again, but not more often than this. */
const NEW_EPISODES_REFRESH_MS = 10 * 60_000;
const PER_PASS = 10;

export interface MatchDeps {
  search?: (name: string) => Promise<AppleResult[]>;
  readFeed?: (url: string) => Promise<ParsedFeed | null>;
  readAppleEpisodes?: (appleId: number) => Promise<FeedEpisode[]>;
  now?: () => Date;
}

const defaultReadFeed = async (url: string) => parseFeed((await fetchPublicText(url)).text);

/** One pass of looking up and reading feeds in a library. Returns true when work remains for a later pass. */
export async function matchPodcasts(libraryId: string, deadline: number, errors: string[], deps: MatchDeps = {}): Promise<boolean> {
  const search = deps.search ?? ((name: string) => searchApplePodcasts(name));
  const readFeed = deps.readFeed ?? defaultReadFeed;
  const readApple = deps.readAppleEpisodes ?? ((id: number) => appleEpisodes(id));
  const now = deps.now?.() ?? new Date();

  // 1. Looking up: folder podcasts not yet matched, with tries left and not tried too recently ("Other episodes" is no podcast).
  const pending = await db
    .select({ id: podcasts.id, name: podcasts.name, attempts: podcasts.matchAttempts, artworkSource: podcasts.artworkSource })
    .from(podcasts)
    .where(
      and(
        eq(podcasts.libraryId, libraryId),
        eq(podcasts.source, "folder"),
        eq(podcasts.matchStatus, "pending"),
        ne(podcasts.sourceKey, "loose"),
        lt(podcasts.matchAttempts, MAX_TRIES),
        or(isNull(podcasts.matchAttemptedAt), lt(podcasts.matchAttemptedAt, new Date(now.getTime() - RETRY_AFTER_MS)))
      )
    )
    .limit(PER_PASS + 1);
  for (const p of pending.slice(0, PER_PASS)) {
    if (Date.now() > deadline) return true;
    await db.update(podcasts).set({ matchAttempts: p.attempts + 1, matchAttemptedAt: now }).where(eq(podcasts.id, p.id));
    let found: AppleResult | null;
    try {
      found = pickMatch(p.name, await search(p.name));
    } catch (err) {
      errors.push(`podcast lookup ${p.name}: ${(err as Error).message}`);
      continue; // tried again later, up to MAX_TRIES
    }
    if (!found) {
      await db.update(podcasts).set({ matchStatus: "unmatched" }).where(eq(podcasts.id, p.id));
      continue;
    }
    await db
      .update(podcasts)
      .set({
        matchStatus: "matched",
        appleId: found.appleId,
        feedUrl: found.feedUrl,
        websiteUrl: found.websiteUrl,
        author: sql`COALESCE(${podcasts.author}, ${found.author})`,
        // The folder's own picture is never replaced.
        ...(p.artworkSource !== "folder" && found.artworkUrl ? { artworkUrl: found.artworkUrl, artworkSource: "online" as const } : {}),
      })
      .where(eq(podcasts.id, p.id));
  }

  // 2. Feeds: matched folder podcasts whose feed hasn't been read lately, or that have episodes not yet looked for in it.
  const feeds = await db
    .select({ id: podcasts.id, name: podcasts.name, feedUrl: podcasts.feedUrl, appleId: podcasts.appleId, artworkSource: podcasts.artworkSource })
    .from(podcasts)
    .where(
      and(
        eq(podcasts.libraryId, libraryId),
        eq(podcasts.source, "folder"),
        isNotNull(podcasts.feedUrl),
        or(
          isNull(podcasts.fetchedAt),
          lt(podcasts.fetchedAt, new Date(now.getTime() - FEED_REFRESH_MS)),
          and(
            lt(podcasts.fetchedAt, new Date(now.getTime() - NEW_EPISODES_REFRESH_MS)),
            sql`EXISTS (SELECT 1 FROM ${titles} WHERE ${titles.podcastId} = ${podcasts.id} AND ${titles.metadataStatus} = 'pending')`
          )
        )
      )
    )
    .limit(PER_PASS + 1);
  for (const p of feeds.slice(0, PER_PASS)) {
    if (Date.now() > deadline) return true;
    let feed: ParsedFeed | null;
    try {
      feed = await readFeed(p.feedUrl!);
      if (!feed) throw new Error("not a podcast feed");
    } catch (err) {
      await db.update(podcasts).set({ fetchedAt: now, fetchError: (err as Error).message.slice(0, 300) }).where(eq(podcasts.id, p.id));
      continue;
    }
    await db
      .update(podcasts)
      .set({
        fetchedAt: now,
        fetchError: null,
        description: sql`COALESCE(${podcasts.description}, ${feed.description})`,
        author: sql`COALESCE(${podcasts.author}, ${feed.author})`,
        ...(p.artworkSource === null && feed.imageUrl ? { artworkUrl: feed.imageUrl, artworkSource: "feed" as const } : {}),
      })
      .where(eq(podcasts.id, p.id));
    // Apple's list dates episodes the feed has dropped; without it, the feed alone still does.
    let apple: FeedEpisode[] = [];
    if (p.appleId !== null) {
      try {
        apple = await readApple(p.appleId);
      } catch (err) {
        errors.push(`podcast episodes ${p.name}: ${(err as Error).message}`);
      }
    }
    await applyFeedToEpisodes(p.id, { ...feed, episodes: withAppleEpisodes(feed.episodes, apple) });
  }
  return pending.length > PER_PASS || feeds.length > PER_PASS;
}

/**
 * Dates (and, where the file had none, describes) a podcast's episodes from its feed. An episode found by its file's name keeps that name;
 * one found by its tags' title or its audio file is called by the feed's title (until the file is renamed). One the feed doesn't have is
 * marked not found, for the admin page to list, unless it was found before (a feed drops old episodes).
 */
export async function applyFeedToEpisodes(podcastId: string, feed: ParsedFeed): Promise<number> {
  const episodes = await db
    .select({ id: titles.id, name: titles.name, tagTitle: titles.tagTitle, fileName: mediaFiles.filename })
    .from(titles)
    .leftJoin(mediaFiles, and(eq(mediaFiles.ownerKind, "title"), eq(mediaFiles.ownerId, titles.id), eq(mediaFiles.partIndex, 0)))
    .where(and(eq(titles.podcastId, podcastId), eq(titles.kind, "audiobook")));
  // An episode already called by the feed's title is found by that title again, as if it were its own name.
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
  return matched.size;
}

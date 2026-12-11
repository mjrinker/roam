/**
 * After a scan groups a library's episodes: each folder podcast is looked up in the Apple Podcasts directory (by name), and a matched one's
 * feed is read for its description and its episodes' dates and descriptions. What the folder says wins: its own picture, an episode's own
 * tags' description. A feed's date beats every other (the tags', the file name's, the storage's).
 */
import { and, eq, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { podcasts, titles } from "@/lib/db/schema";
import { appleEpisodes, pickMatch, searchApplePodcasts, type AppleResult } from "./apple";
import { parseFeed, type FeedEpisode, type ParsedFeed } from "./feed";
import { fetchPublicText } from "./safe-fetch";
import { applyFeedToFolderPodcast } from "./merge";
import { FEED_POLL_MS } from "./feed-episodes";
import { absorbFeedPodcast } from "./feeds";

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
    // A show the library already follows by its feed: one podcast, the files and the feed's episodes together.
    await absorbFeedPodcast(p.id);
  }

  // 2. Feeds: matched folder podcasts whose feed hasn't been read lately, or that have episodes not yet looked for in it.
  const feeds = await db
    .select({ id: podcasts.id, name: podcasts.name, feedUrl: podcasts.feedUrl, appleId: podcasts.appleId, artworkSource: podcasts.artworkSource, followsFeed: podcasts.followsFeed })
    .from(podcasts)
    .where(
      and(
        eq(podcasts.libraryId, libraryId),
        eq(podcasts.source, "folder"),
        isNotNull(podcasts.feedUrl),
        or(
          isNull(podcasts.fetchedAt),
          lt(podcasts.fetchedAt, new Date(now.getTime() - FEED_REFRESH_MS)),
          // One whose feed an admin added lists the feed's new episodes, so it's read as often as a followed feed.
          and(eq(podcasts.followsFeed, true), lt(podcasts.fetchedAt, new Date(now.getTime() - FEED_POLL_MS))),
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
    await applyFeedToFolderPodcast({ id: p.id, libraryId, followsFeed: p.followsFeed }, feed, apple);
  }
  return pending.length > PER_PASS || feeds.length > PER_PASS;
}

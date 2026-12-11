/**
 * Reading a podcast library: its podcasts, and one podcast's episodes. Every query starts from the EPISODES a profile may see (library
 * access and the age limit applied first), so a podcast whose episodes are all hidden never appears, nor its name, count or picture.
 */
import { and, asc, desc, eq, sql, type SQL } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { contentFilter, type AccessProfile } from "@/lib/content/access";
import { libraryVisible, type LibraryActor } from "@/lib/content/library-access";
import { libraries, mediaFiles, podcasts, titles, viewerPodcastPrefs, watchState } from "@/lib/db/schema";
import { isValidSpeed } from "@/lib/player/speed";

type Db = PgDatabase<PgQueryResultHKT, Record<string, unknown>>;

export interface Scope {
  actor: LibraryActor;
  viewer: AccessProfile & { id: string };
}

export interface PodcastCard {
  id: string;
  name: string;
  author: string | null;
  /** The podcast's own picture (its folder's, the directory's or the feed's), else its newest episode's cover. */
  artworkUrl: string | null;
  episodeCount: number;
  /** Episodes this profile hasn't finished. */
  unplayedCount: number;
  latestAt: Date | null;
}

export interface EpisodeRow {
  id: string;
  name: string;
  description: string | null;
  releasedAt: Date | null;
  durationSeconds: number | null;
  /** Where this profile left off (0 when never started), and whether it finished. */
  positionSeconds: number;
  finished: boolean;
}

export interface PodcastPage {
  podcast: PodcastCard & { libraryId: string; libraryName: string; description: string | null; websiteUrl: string | null; source: "folder" | "feed"; followsFeed: boolean; matched: boolean };
  episodes: EpisodeRow[];
  /** This profile's choices for the podcast. */
  oldestFirst: boolean;
  speed: number | null;
}

const MAX_PODCASTS = 1000;

const inPodcastLibrary = (ex: Db, scope: Scope): SQL => and(eq(libraries.kind, "podcasts"), libraryVisible(ex, scope.actor)) as SQL;
const visibleEpisode = (scope: Scope, alias: SQL) => sql`ve.podcast_id = ${alias} AND ve.kind = 'audiobook' AND ${contentFilter(scope.viewer, sql`ve.rating_ages`) ?? sql`true`}`;

const cardColumns = (scope: Scope) => ({
  id: podcasts.id,
  name: podcasts.name,
  author: podcasts.author,
  artworkUrl: sql<string | null>`COALESCE(${podcasts.artworkUrl}, (SELECT ve.poster_url FROM titles ve WHERE ${visibleEpisode(scope, sql`podcasts.id`)} AND ve.poster_url IS NOT NULL ORDER BY ve.released_at DESC NULLS LAST, ve.id LIMIT 1))`,
  episodeCount: sql<number>`(SELECT count(*)::int FROM titles ve WHERE ${visibleEpisode(scope, sql`podcasts.id`)})`,
  unplayedCount: sql<number>`(SELECT count(*)::int FROM titles ve WHERE ${visibleEpisode(scope, sql`podcasts.id`)} AND NOT EXISTS (SELECT 1 FROM watch_state ws WHERE ws.viewer_id = ${scope.viewer.id} AND ws.owner_kind = 'title' AND ws.owner_id = ve.id AND ws.finished))`,
  latestAt: sql<Date | null>`(SELECT max(ve.released_at) FROM titles ve WHERE ${visibleEpisode(scope, sql`podcasts.id`)})`,
});

const toDate = (v: Date | string | null): Date | null => (v === null ? null : v instanceof Date ? v : new Date(v));

/** A library's podcasts, the one with the newest episode first. Null when it isn't a podcast library this profile can see. */
export async function listPodcasts(ex: Db, scope: Scope & { libraryId: string }): Promise<PodcastCard[] | null> {
  const [library] = await ex.select({ id: libraries.id }).from(libraries).where(and(eq(libraries.id, scope.libraryId), inPodcastLibrary(ex, scope)));
  if (!library) return null;
  const rows = await ex
    .select(cardColumns(scope))
    .from(podcasts)
    .where(eq(podcasts.libraryId, scope.libraryId))
    .orderBy(asc(podcasts.sortKey), asc(podcasts.id))
    .limit(MAX_PODCASTS);
  return rows
    .map((r) => ({ ...r, latestAt: toDate(r.latestAt) }))
    .filter((r) => r.episodeCount > 0)
    .sort((a, b) => (b.latestAt?.getTime() ?? -Infinity) - (a.latestAt?.getTime() ?? -Infinity));
}

/** Whether this profile may see a podcast (its library, and at least one of its episodes): a cheap check for its picture and settings. */
export async function podcastVisible(ex: Db, scope: Scope & { podcastId: string }): Promise<boolean> {
  const [row] = await ex
    .select({ id: podcasts.id })
    .from(podcasts)
    .innerJoin(libraries, eq(libraries.id, podcasts.libraryId))
    .where(and(eq(podcasts.id, scope.podcastId), inPodcastLibrary(ex, scope), sql`EXISTS (SELECT 1 FROM titles ve WHERE ${visibleEpisode(scope, sql`podcasts.id`)})`));
  return !!row;
}

/** One podcast with its episodes as this profile sees them (newest first, or oldest first if it chose so). Null when it isn't visible. */
export async function getPodcast(ex: Db, scope: Scope & { podcastId: string }): Promise<PodcastPage | null> {
  const [row] = await ex
    .select({
      ...cardColumns(scope),
      libraryId: libraries.id,
      libraryName: libraries.name,
      description: podcasts.description,
      websiteUrl: podcasts.websiteUrl,
      source: podcasts.source,
      followsFeed: podcasts.followsFeed,
      matched: sql<boolean>`${podcasts.matchStatus} = 'matched'`,
    })
    .from(podcasts)
    .innerJoin(libraries, eq(libraries.id, podcasts.libraryId))
    .where(and(eq(podcasts.id, scope.podcastId), inPodcastLibrary(ex, scope)));
  if (!row || row.episodeCount === 0) return null;

  const [prefs] = await ex
    .select({ speed: viewerPodcastPrefs.speed, oldestFirst: viewerPodcastPrefs.oldestFirst })
    .from(viewerPodcastPrefs)
    .where(and(eq(viewerPodcastPrefs.viewerId, scope.viewer.id), eq(viewerPodcastPrefs.podcastId, scope.podcastId)));
  const oldestFirst = prefs?.oldestFirst ?? false;

  const episodes = await ex
    .select({
      id: titles.id,
      name: titles.name,
      description: titles.overview,
      releasedAt: titles.releasedAt,
      durationSeconds: mediaFiles.durationSeconds,
      positionSeconds: sql<number>`COALESCE(${watchState.positionSeconds}, 0)`,
      finished: sql<boolean>`COALESCE(${watchState.finished}, false)`,
    })
    .from(titles)
    .leftJoin(mediaFiles, and(eq(mediaFiles.ownerKind, "title"), eq(mediaFiles.ownerId, titles.id), eq(mediaFiles.partIndex, 0)))
    .leftJoin(watchState, and(eq(watchState.viewerId, scope.viewer.id), eq(watchState.ownerKind, "title"), eq(watchState.ownerId, titles.id)))
    .where(and(eq(titles.podcastId, scope.podcastId), eq(titles.kind, "audiobook"), contentFilter(scope.viewer, titles.ratingAges)))
    .orderBy(
      oldestFirst ? sql`${titles.releasedAt} ASC NULLS FIRST` : sql`${titles.releasedAt} DESC NULLS LAST`,
      oldestFirst ? asc(titles.sortKey) : desc(titles.sortKey),
      asc(titles.id)
    );

  return {
    podcast: { ...row, latestAt: toDate(row.latestAt) },
    episodes,
    oldestFirst,
    speed: prefs?.speed != null && isValidSpeed(prefs.speed) ? prefs.speed : null,
  };
}

/** The ids of a podcast's episodes in the order this profile lists them, for playing one after another. Null when it isn't visible. */
export async function podcastEpisodeIds(ex: Db, scope: Scope & { podcastId: string }): Promise<string[] | null> {
  const page = await getPodcast(ex, scope);
  return page ? page.episodes.map((e) => e.id) : null;
}

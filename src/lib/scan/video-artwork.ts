/**
 * Descriptive tags and artwork for the titles of a video library, read from the files themselves.
 * Two capped passes, run after probing: (1) once per video whose duration probe succeeded, read its
 * embedded title, year, description and cover; (2) for titles still without a picture, ask Box for
 * its generated thumbnail. Pictures live in `title_artwork` (never read by list queries) and a
 * title's `poster_url` is set ONLY once an image really exists, so a card never shows a broken one.
 * `tag_attempts` caps retries so an unreadable file isn't re-tried on every scan.
 */
import { and, asc, eq, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { mediaFiles, titles } from "@/lib/db/schema";
import { StorageReauthRequiredError } from "@/lib/storage/reauth";
import type { StorageProvider } from "@/lib/storage/provider";
import { probeEpubTags } from "@/lib/ebooks/epub";
import { probeMp3Tags } from "@/lib/scan/id3-tags";
import { probeMp4Tags } from "@/lib/scan/mp4-duration";
import { storeArtwork } from "@/lib/scan/artwork-store";
import { VIDEO_PROFILE, type TreeProfile } from "@/lib/scan/tree-profile";
import { releaseDateFromTag } from "@/lib/podcasts/dates";

export const MAX_TAG_ATTEMPTS = 3;
/**
 * Audio files whose tags were read before this moment did not have their genre read. They are read again (once: the read stamps them
 * with a later time), so genres appear without anyone rescanning from scratch or touching the database.
 */
export const GENRE_TAGS_SINCE = new Date("2026-10-10T00:00:00Z");
export const MAX_THUMB_ATTEMPTS = 3;
/** Box may still be generating a thumbnail; wait this long between asks. */
const THUMB_RETRY_AFTER_MS = 10 * 60 * 1000;
const BATCH = 100;

/** Titles whose tags still need reading: never read, or (audio) read before genres were. The save uses the same test, so a concurrent scan can't save twice. */
const notReadYet = (profile: TreeProfile) =>
  profile.artistAsAuthor ? or(isNull(titles.tagsAttemptedAt), lt(titles.tagsAttemptedAt, GENRE_TAGS_SINCE)) : isNull(titles.tagsAttemptedAt);
const CONCURRENCY = 3;

async function inBatches<T>(items: T[], deadline: number, fn: (item: T) => Promise<void>): Promise<boolean> {
  for (let i = 0; i < items.length; i += CONCURRENCY) {
    if (Date.now() > deadline) return true;
    const results = await Promise.allSettled(items.slice(i, i + CONCURRENCY).map(fn));
    for (const r of results) {
      if (r.status === "rejected" && r.reason instanceof StorageReauthRequiredError) throw r.reason;
    }
  }
  return false;
}

interface FileTags {
  title: string | null;
  artist: string | null;
  album: string | null;
  year: number | null;
  /** The full release date the file's tags give, as written (audio and MP4; podcasts date episodes by it). */
  date?: string | null;
  description: string | null;
  /** The genres the file names (audio only; empty for everything else). */
  genres?: string[];
  /** Every author, when the file names several (the first is `artist`). */
  authors?: string[];
  /** Where the book sits in its series ("2"). */
  seriesPosition?: string | null;
  cover: { contentType: "image/jpeg" | "image/png"; bytes: Uint8Array } | null;
}

/** An MP3 carries ID3 tags; everything else Roam reads (MP4 video, m4a, m4b) carries MP4 atoms. */
async function readFileTags(
  provider: StorageProvider,
  file: { fileId: string; size: number | null; container: string | null }
): Promise<FileTags> {
  const fetchRange = (s: number, e: number) => provider.fetchByteRange(file.fileId, s, e);
  const size = file.size as number;
  const container = (file.container ?? "").toLowerCase();
  if (container === "epub") {
    const book = await probeEpubTags(fetchRange, size);
    return { title: book.title, artist: book.authors[0] ?? null, authors: book.authors, album: book.series, seriesPosition: book.seriesPosition, year: book.year, description: book.description, cover: book.cover };
  }
  // A PDF's picture comes from Box's own thumbnail (the pass below); its name stays the file's.
  if (container === "pdf") return { title: null, artist: null, album: null, year: null, description: null, cover: null };
  // An MP3 can only be in an audio library (video libraries don't accept the extension), so the file type decides.
  if (container === "mp3") return probeMp3Tags(fetchRange, size);
  return probeMp4Tags(fetchRange, size);
}

/**
 * What a read's tags set on the title. Every kind but podcasts: the embedded title (which a rescan then never
 * overwrites). Every kind: the year. Video: the description. Audio: the artist as the author (explicitly null when
 * the file names none, so a replaced file can't keep a stale one), the description, and the album as the
 * series, but only when it isn't just the title again (an m4b's album usually is).
 */
function titleColumns(tags: FileTags, profile: TreeProfile, currentName: string) {
  const base = {
    // A podcast episode keeps its file's name (see tagTitle below).
    ...(tags.title && !profile.groupsIntoPodcasts ? { name: tags.title, nameSource: "embedded" as const } : {}),
    ...(tags.year ? { year: tags.year } : {}),
    ...(tags.description ? { overview: tags.description } : {}),
  };
  if (profile.groupsIntoPodcasts) {
    // An episode: the album names its podcast (used to group loose files), and the tags' date is when it came out (beating a guess from
    // the file's name or date, but never a date from the podcast's feed).
    const released = releaseDateFromTag(tags.date);
    return {
      ...base,
      // An episode keeps its file's name; the tags' title is kept only to find it in the feed.
      tagTitle: tags.title?.toWellFormed() ?? null,
      // A title read just now is another chance to find an episode its file's name didn't.
      metadataStatus: sql`CASE WHEN ${titles.metadataStatus} = 'not_found' THEN 'pending' ELSE ${titles.metadataStatus} END`,
      seriesName: tags.album?.toWellFormed() ?? null,
      ...(released
        ? {
            releasedAt: sql`CASE WHEN ${titles.releasedAtSource} = 'feed' THEN ${titles.releasedAt} ELSE ${released.toISOString()}::timestamptz END`,
            releasedAtSource: sql`CASE WHEN ${titles.releasedAtSource} = 'feed' THEN 'feed' ELSE 'tag' END`,
          }
        : {}),
    };
  }
  if (!profile.artistAsAuthor) return base;
  const effectiveTitle = (tags.title ?? currentName).trim().toLowerCase();
  const album = tags.album && tags.album.trim().toLowerCase() !== effectiveTitle ? tags.album : null;
  const authors = tags.authors?.length ? tags.authors.map((a) => a.toWellFormed()) : tags.artist ? [tags.artist.toWellFormed()] : null;
  return { ...base, authors, genres: tags.genres ?? [], seriesName: album?.toWellFormed() ?? null, ...(tags.seriesPosition ? { seriesPosition: tags.seriesPosition } : {}) };
}

/** Returns true when work remains (batch cap or deadline hit), so the scan stays incomplete and another pass follows. */
export async function readTagsAndArtwork(
  provider: StorageProvider,
  libraryId: string,
  deadline: number,
  errors: string[],
  profile: TreeProfile = VIDEO_PROFILE
): Promise<boolean> {
  // 1. Tags: videos whose duration probe succeeded and whose tags haven't been read.
  const untagged = await db
    .select({
      titleId: titles.id,
      currentName: titles.name,
      fileId: mediaFiles.boxFileId,
      filename: mediaFiles.filename,
      container: mediaFiles.container,
      size: mediaFiles.sizeBytes,
    })
    .from(titles)
    .innerJoin(mediaFiles, and(eq(mediaFiles.ownerKind, "title"), eq(mediaFiles.ownerId, titles.id), eq(mediaFiles.partIndex, 0), eq(mediaFiles.id, sql`(SELECT m2.id FROM media_files m2 WHERE m2.owner_kind = 'title' AND m2.owner_id = ${titles.id} AND m2.part_index = 0 ORDER BY m2.version_label LIMIT 1)`)))
    .where(
      and(
        eq(titles.libraryId, libraryId),
        ne(titles.kind, "photo"),
        // Never read, or (audio) read before genres were: those are read once more so their genre is picked up.
        notReadYet(profile),
        lt(titles.tagAttempts, MAX_TAG_ATTEMPTS),
        eq(mediaFiles.probeStatus, "ok"),
        isNotNull(mediaFiles.sizeBytes),
        // A podcast feed's episode is not in the storage: its tags are the feed's.
        isNull(mediaFiles.remoteUrl)
      )
    )
    .orderBy(asc(titles.id))
    .limit(BATCH);
  let incomplete = untagged.length === BATCH;

  incomplete =
    (await inBatches(untagged, deadline, async (t) => {
      // Counted up front: if reading this file takes the whole function down, it still counts, so one
      // poisoned file can never stall every future scan.
      await db.update(titles).set({ tagAttempts: sql`${titles.tagAttempts} + 1` }).where(eq(titles.id, t.titleId));
      try {
        const tags = await readFileTags(provider, t);
        await db.transaction(async (tx) => {
          const now = new Date();
          await tx
            .update(titles)
            .set({
              ...titleColumns(tags, profile, t.currentName),
              tagsAttemptedAt: now,
              // The attempt counted up front succeeded, so it doesn't count against the thumbnail tries.
              tagAttempts: sql`greatest(${titles.tagAttempts} - 1, 0)`,
              updatedAt: now,
            })
            .where(and(eq(titles.id, t.titleId), notReadYet(profile)));
          if (tags.cover) await storeArtwork(tx, t.titleId, tags.cover, "embedded");
        });
      } catch (err) {
        if (err instanceof StorageReauthRequiredError) throw err;
        errors.push(`tags ${t.filename}: ${(err as Error).message}`);
      }
    })) || incomplete;

  // 2. Pictures: titles that still have none (no embedded cover): Box's own thumbnail. Independent of the
  // tag read (a file whose tags can't be read can still have a thumbnail), with its own attempt count and
  // a pause between asks, since Box answers "not ready yet" for a while after a file appears.
  if (!profile.thumbnails || !provider.fetchThumbnail) return incomplete;
  const fetchThumbnail = provider.fetchThumbnail.bind(provider);
  const retryBefore = new Date(Date.now() - THUMB_RETRY_AFTER_MS);
  const pictureless = await db
    .select({ titleId: titles.id, fileId: mediaFiles.boxFileId, filename: mediaFiles.filename })
    .from(titles)
    .innerJoin(mediaFiles, and(eq(mediaFiles.ownerKind, "title"), eq(mediaFiles.ownerId, titles.id), eq(mediaFiles.partIndex, 0), eq(mediaFiles.id, sql`(SELECT m2.id FROM media_files m2 WHERE m2.owner_kind = 'title' AND m2.owner_id = ${titles.id} AND m2.part_index = 0 ORDER BY m2.version_label LIMIT 1)`)))
    .where(
      and(
        eq(titles.libraryId, libraryId),
        ne(titles.kind, "photo"),
        isNull(titles.posterUrl),
        lt(titles.thumbAttempts, MAX_THUMB_ATTEMPTS),
        or(isNull(titles.thumbAttemptedAt), lt(titles.thumbAttemptedAt, retryBefore)),
        eq(mediaFiles.probeStatus, "ok"),
        isNotNull(mediaFiles.sizeBytes),
        isNull(mediaFiles.remoteUrl)
      )
    )
    .orderBy(asc(titles.id))
    .limit(BATCH);
  if (pictureless.length === BATCH) incomplete = true;

  return (
    (await inBatches(pictureless, deadline, async (t) => {
      // Counted and time-stamped up front, like tag reads: a failure that kills the function still counts.
      await db
        .update(titles)
        .set({ thumbAttempts: sql`${titles.thumbAttempts} + 1`, thumbAttemptedAt: new Date() })
        .where(eq(titles.id, t.titleId));
      try {
        const thumb = await fetchThumbnail(t.fileId);
        if (thumb) await storeArtwork(db, t.titleId, thumb, "box");
      } catch (err) {
        if (err instanceof StorageReauthRequiredError) throw err;
        errors.push(`thumbnail ${t.filename}: ${(err as Error).message}`);
      }
    })) || incomplete
  );
}

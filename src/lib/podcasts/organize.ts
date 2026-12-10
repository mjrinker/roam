/**
 * Groups a podcast library's episodes into podcasts (see placement.ts), after a scan has read their tags. Safe to run any number of times:
 * it only writes what differs. Moving a file to another podcast's folder in the storage moves it on the next scan.
 *
 * The app has ONE database connection: each chunk is a single transaction that uses only `tx`.
 */
import { and, asc, eq, gt, isNull, notExists, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { podcasts, titles } from "@/lib/db/schema";
import { deleteOrphanImages } from "@/lib/scan/artwork-store";
import { placeEpisode } from "./placement";

const CHUNK = 500;

/** Two passes over one library at once could each create the same podcast or sweep one the other is about to use. */
export const lockPodcastLibrary = (tx: Pick<typeof db, "execute">, libraryId: string) => tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"podcasts:" + libraryId}))`);

export interface OrganizeResult {
  /** Episodes whose podcast was set or changed. */
  placed: number;
  /** False if the time ran out first: the caller runs another pass (what was done is kept). */
  complete: boolean;
}

export async function organizePodcastLibrary(libraryId: string, deadline = Infinity): Promise<OrganizeResult> {
  let after = "00000000-0000-0000-0000-000000000000";
  let placed = 0;
  while (true) {
    if (Date.now() > deadline) return { placed, complete: false };
    const rows = await db
      .select({ id: titles.id, folderPath: titles.folderPath, album: titles.seriesName, podcastId: titles.podcastId })
      .from(titles)
      // Only files from the storage: a feed's episodes belong to their feed's podcast, whatever their (absent) folder says.
      .where(and(eq(titles.libraryId, libraryId), eq(titles.kind, "audiobook"), sql`${titles.boxFolderId} LIKE 'file:%'`, gt(titles.id, after)))
      .orderBy(asc(titles.id))
      .limit(CHUNK);
    if (rows.length === 0) break;
    after = rows[rows.length - 1].id;
    const places = rows.map((r) => ({ row: r, place: placeEpisode(r.folderPath, r.album) }));

    placed += await db.transaction(async (tx) => {
      await lockPodcastLibrary(tx, libraryId);
      const wanted = new Map(places.map(({ place }) => [place.key, place]));
      // The no-op update makes RETURNING include podcasts that already existed. A podcast's name follows its folder (or tag) as it is now.
      const found = await tx
        .insert(podcasts)
        .values([...wanted.values()].map((p) => ({ libraryId, source: "folder" as const, sourceKey: p.key, name: p.name, sortKey: p.sortKey })))
        .onConflictDoUpdate({ target: [podcasts.libraryId, podcasts.source, podcasts.sourceKey], set: { name: sql`excluded.name`, sortKey: sql`excluded.sort_key` } })
        .returning({ id: podcasts.id, key: podcasts.sourceKey });
      const idOf = new Map(found.map((f) => [f.key, f.id]));
      const changed = places.map(({ row, place }) => ({ id: row.id, before: row.podcastId, podcastId: idOf.get(place.key)! })).filter((c) => c.before !== c.podcastId);
      if (changed.length > 0) {
        const values = changed.map((c) => sql`(${c.id}::uuid, ${c.podcastId}::uuid)`);
        await tx.execute(sql`
          UPDATE titles t SET podcast_id = v.podcast_id
          FROM (VALUES ${sql.join(values, sql`, `)}) AS v(id, podcast_id)
          WHERE t.id = v.id AND t.library_id = ${libraryId}`);
      }
      return changed.length;
    });
  }
  await sweepEmptyPodcasts(libraryId);
  return { placed, complete: true };
}

/** Removes folder podcasts left with no episodes (their files left the storage or moved to another podcast), with their folder pictures. */
export async function sweepEmptyPodcasts(libraryId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await lockPodcastLibrary(tx, libraryId);
    const gone = await tx
      .delete(podcasts)
      .where(
        and(
          eq(podcasts.libraryId, libraryId),
          eq(podcasts.source, "folder"),
          notExists(tx.select({ one: sql`1` }).from(titles).where(eq(titles.podcastId, podcasts.id)))
        )
      )
      .returning({ hash: podcasts.artworkImageHash });
    await deleteOrphanImages(tx, [...new Set(gone.map((g) => g.hash).filter((h): h is string => h !== null))]);
  });
}

/** Episodes of this library not yet given a podcast (a quick check for whether a grouping pass is due). */
export async function hasUnplacedEpisodes(libraryId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: titles.id })
    .from(titles)
    .where(and(eq(titles.libraryId, libraryId), eq(titles.kind, "audiobook"), isNull(titles.podcastId), sql`${titles.boxFolderId} LIKE 'file:%'`))
    .limit(1);
  return !!row;
}


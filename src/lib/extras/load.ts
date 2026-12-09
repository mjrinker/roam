import { and, asc, eq, inArray } from "drizzle-orm";
import { libraryVisible, type LibraryActor } from "@/lib/content/library-access";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { libraries, mediaFiles, titleExtras, titles } from "@/lib/db/schema";
import { isBrowserPlayableMedia } from "@/lib/scan/codec-support";
import { EXTRA_CATEGORIES, type ExtraCategory } from "./categories";

type Db = PgDatabase<PgQueryResultHKT, Record<string, unknown>>;

export interface ExtraItem {
  id: string;
  name: string;
  category: ExtraCategory;
  durationSeconds: number;
}

/**
 * A movie's (or show's) extras that are ready to play (every part's length is known, and in a format browsers play), grouped by type in
 * the usual order, each group A to Z. A split extra is one item, as long as all its parts together.
 */
export async function loadTitleExtras(ex: Db, titleId: string): Promise<{ category: ExtraCategory; items: ExtraItem[] }[]> {
  const rows = await ex
    .select({ id: titleExtras.id, name: titleExtras.name, category: titleExtras.category, durationSeconds: mediaFiles.durationSeconds, videoCodec: mediaFiles.videoCodec, audioCodec: mediaFiles.audioCodec })
    .from(titleExtras)
    .innerJoin(mediaFiles, and(eq(mediaFiles.ownerKind, "extra"), eq(mediaFiles.ownerId, titleExtras.id)))
    .where(eq(titleExtras.titleId, titleId))
    .orderBy(asc(titleExtras.name), asc(titleExtras.id), asc(mediaFiles.partIndex));
  const byExtra = new Map<string, ExtraItem & { ready: boolean }>();
  for (const r of rows) {
    const item = byExtra.get(r.id) ?? { id: r.id, name: r.name, category: r.category, durationSeconds: 0, ready: true };
    if (r.durationSeconds == null || !isBrowserPlayableMedia(r.videoCodec, r.audioCodec)) item.ready = false;
    else item.durationSeconds += r.durationSeconds;
    byExtra.set(r.id, item);
  }
  const ready: ExtraItem[] = [...byExtra.values()].filter((r) => r.ready).map((r) => ({ id: r.id, name: r.name, category: r.category, durationSeconds: r.durationSeconds }));
  return EXTRA_CATEGORIES.map((category) => ({ category, items: ready.filter((r) => r.category === category) })).filter((g) => g.items.length > 0);
}

/** One extra with its movie or show, for the watch page - only when it is in a library this actor can see. */
export async function loadExtraForWatch(ex: Db, actor: LibraryActor, extraId: string) {
  const [row] = await ex
    .select({ extra: titleExtras, movie: titles })
    .from(titleExtras)
    .innerJoin(titles, eq(titleExtras.titleId, titles.id))
    .innerJoin(libraries, eq(titles.libraryId, libraries.id))
    .where(and(eq(titleExtras.id, extraId), inArray(titles.kind, ["movie", "show"]), libraryVisible(ex, actor)))
    .limit(1);
  return row ?? null;
}

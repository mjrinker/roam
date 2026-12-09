/** A movie's extras (trailers, featurettes ...): found in its Box folder by Plex's naming and kept in step with it on every scan. */
import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { mediaFiles, titleExtras } from "@/lib/db/schema";
import { extraCategoryOfFile, extraCategoryOfFolder, parseExtraFileName, type ExtraCategory } from "@/lib/extras/categories";
import { isBrowserFriendlyVariant, isVideoFile } from "@/lib/scan/conventions";
import type { StorageEntry, StorageProvider } from "@/lib/storage/provider";

/** A video file smaller than this is a stub (e.g. a 90-byte QuickTime reference file), not something to play. */
const MIN_EXTRA_BYTES = 10_000;

export interface FoundExtra {
  /** Its first part: the file whose id ties the extra to its row from scan to scan. */
  entry: StorageEntry;
  /** Every file of it in playing order: one, or the pieces of a split extra ("Making Of-featurette - pt1.mp4", "- pt2.mp4"). */
  parts: StorageEntry[];
  category: ExtraCategory;
  name: string;
}

/**
 * The extras in a movie folder's listing: files named with a type suffix, and the videos inside subfolders named for a type (one
 * level down, as Plex does). The pieces of a split extra (same name and type, in the same folder, each with a part number) are one
 * extra that plays them in order, as a split film does. `complete` is false when a subfolder couldn't be listed, in which case
 * nothing may be removed on that evidence.
 */
export async function findExtras(provider: Pick<StorageProvider, "listFolder">, children: StorageEntry[]): Promise<{ found: FoundExtra[]; complete: boolean }> {
  const found: FoundExtra[] = [];
  const split = new Map<string, { extra: FoundExtra; order: Map<string, number> }>();
  const seen = new Set<string>();
  const add = (entry: StorageEntry, category: ExtraCategory, place: string) => {
    if (seen.has(entry.id) || !isVideoFile(entry.name) || isBrowserFriendlyVariant(entry.name)) return;
    if (entry.sizeBytes != null && entry.sizeBytes < MIN_EXTRA_BYTES) return;
    seen.add(entry.id);
    const { name, part, retired } = parseExtraFileName(entry.name);
    if (retired) return;
    if (part === null) {
      found.push({ entry, parts: [entry], category, name });
      return;
    }
    const key = `${place}\u0000${category}\u0000${name.toLowerCase()}`;
    const group = split.get(key);
    if (group) {
      group.extra.parts.push(entry);
      group.order.set(entry.id, part);
    } else {
      const extra: FoundExtra = { entry, parts: [entry], category, name };
      split.set(key, { extra, order: new Map([[entry.id, part]]) });
      found.push(extra);
    }
  };
  for (const c of children) {
    if (c.kind !== "file") continue;
    const category = extraCategoryOfFile(c.name);
    if (category) add(c, category, "");
  }
  let complete = true;
  for (const folder of children) {
    if (folder.kind !== "folder") continue;
    const category = extraCategoryOfFolder(folder.name);
    if (!category) continue;
    try {
      // A file's own suffix says more than a catch-all "Other" or "Extras" folder does.
      for (const f of await provider.listFolder(folder.id)) if (f.kind === "file") add(f, category === "other" ? (extraCategoryOfFile(f.name) ?? category) : category, folder.id);
    } catch {
      complete = false;
    }
  }
  for (const { extra, order } of split.values()) {
    extra.parts.sort((a, b) => order.get(a.id)! - order.get(b.id)! || a.name.localeCompare(b.name, undefined, { numeric: true }));
    extra.entry = extra.parts[0];
  }
  found.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }) || a.entry.id.localeCompare(b.entry.id));
  return { found, complete };
}

/**
 * Makes a title's extras match what was found: new ones added, renamed ones updated, gone ones removed (with their files' records). An
 * extra's files are its parts in order; a file that used to be an extra of its own and is now a later part of a split one stops being
 * listed by itself.
 */
export async function syncTitleExtras(titleId: string, found: FoundExtra[], complete = true): Promise<void> {
  await db.transaction(async (tx) => {
    const ids = found.map((f) => f.entry.id);
    const laterParts = found.flatMap((f) => f.parts.slice(1).map((p) => p.id));
    const stale = await tx
      .select({ id: titleExtras.id })
      .from(titleExtras)
      .where(
        and(
          eq(titleExtras.titleId, titleId),
          complete
            ? ids.length > 0
              ? notInArray(titleExtras.boxFileId, ids)
              : undefined
            : laterParts.length > 0
              ? inArray(titleExtras.boxFileId, laterParts)
              : sql`false`
        )
      );
    if (stale.length > 0) {
      const staleIds = stale.map((s) => s.id);
      await tx.delete(mediaFiles).where(and(eq(mediaFiles.ownerKind, "extra"), inArray(mediaFiles.ownerId, staleIds)));
      await tx.delete(titleExtras).where(inArray(titleExtras.id, staleIds));
    }
    for (const f of found) {
      const [row] = await tx
        .insert(titleExtras)
        .values({ titleId, category: f.category, name: f.name, boxFileId: f.entry.id })
        .onConflictDoUpdate({ target: [titleExtras.titleId, titleExtras.boxFileId], set: { category: f.category, name: f.name } })
        .returning({ id: titleExtras.id });
      const owned = and(eq(mediaFiles.ownerKind, "extra"), eq(mediaFiles.ownerId, row.id));
      const partIds = f.parts.map((p) => p.id);
      // Files no longer part of it go; the rest are parked at negative part numbers first, so parts that change places never collide.
      await tx.delete(mediaFiles).where(and(owned, notInArray(mediaFiles.boxFileId, partIds)));
      await tx.update(mediaFiles).set({ partIndex: sql`-${mediaFiles.partIndex} - 1` }).where(and(owned, inArray(mediaFiles.boxFileId, partIds)));
      for (const [partIndex, part] of f.parts.entries()) {
        await tx
          .insert(mediaFiles)
          .values({
            ownerKind: "extra",
            ownerId: row.id,
            partIndex,
            boxFileId: part.id,
            filename: part.name,
            sizeBytes: part.sizeBytes,
            container: part.name.slice(part.name.lastIndexOf(".") + 1).toLowerCase(),
          })
          .onConflictDoUpdate({
            target: [mediaFiles.ownerKind, mediaFiles.ownerId, mediaFiles.boxFileId],
            set: { partIndex, filename: part.name, sizeBytes: part.sizeBytes },
          });
      }
    }
  });
}

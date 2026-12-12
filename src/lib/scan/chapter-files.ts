/**
 * Chapter files beside movies and episodes (see lib/chapters/parse for the names and formats): read on every scan of the folder and
 * stored on the videos' media_files rows (chapters_source = 'file'), where they outrank the chapters inside the video. Removing the
 * file hands the video back to its own chapters.
 *
 * Which file a video uses, most specific first:
 * 1. One named for the video file itself ("Movie (2020) - pt1.chapters.txt" for "Movie (2020) - pt1.mp4"): its times are that file's own.
 * 2. One named for the video without its part marker ("Movie (2020) {edition-Extended}.chapters.txt" for "Movie (2020)
 *    {edition-Extended} - pt1.mp4" and "- pt2.mp4"), then without its resolution label as well (the same file also covers "Movie (2020)
 *    {edition-Extended} - 480p - pt1.mp4"): its times are the whole movie's, across its parts. Nothing else of the name may differ, so
 *    "Movie (2020).chapters.txt" never covers the Extended edition, a different cut whose times would be wrong.
 * 3. Episodes (in a season's folder): one whose name has the video's episode marker as the video's name writes it ("S01E03.chapters.txt"),
 *    optionally with more of the video's name around it ("Show - S01E03 - Pilot.chapters.txt"); the longest that fits wins. The same as 2.
 * 4. In a movie's own folder, one named only "chapters.txt", "metadata.txt" or "ffmetadata.txt" (and the like): the same as 2, for every
 *    video there that nothing above covers.
 *
 * A file whose times cover a whole movie is stored on the movie's first part, with the other parts' chapters emptied, which puts the
 * times on the playback clock as they are (lib/chapters/rows). A .chapters.txt of names only names the chapters inside the video(s), in
 * order, keeping their times.
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { mediaFiles } from "@/lib/db/schema";
import { chapterFileKind, chapterFileVideoBase, isChapterFile, parseChapterFile, parseChapterNames } from "@/lib/chapters/parse";
import { cleanChapters, type Chapter } from "@/lib/chapters/chapters";
import { episodeMarkerText, isBrowserFriendlyVariant, isExtraFile, isVideoFile, splitVersionLabel, withoutSplitMarker } from "@/lib/scan/conventions";
import { probeMp4 } from "@/lib/scan/mp4-duration";
import { StorageReauthRequiredError } from "@/lib/storage/reauth";
import type { StorageEntry, StorageProvider } from "@/lib/storage/provider";

/** A chapter file is a few KB; anything bigger is read only up to here. */
const MAX_READ_BYTES = 256 * 1024;
/** When one name has several chapter files, the better-defined format wins. */
const FORMAT_RANK: Record<string, number> = { xml: 0, vtt: 1, ffmetadata: 2, txt: 3 };

const baseName = (fileName: string) => fileName.replace(/\.[^.]+$/, "").toLowerCase();

/**
 * How a chapter file covers a video: "file" when it is named for exactly that video file (its times are the file's own), "playback"
 * otherwise (its times are the whole movie's or episode's, across its parts).
 */
export type ChapterFileScope = "file" | "playback";

export interface ChapterFileMatch {
  file: StorageEntry;
  chapterFile: StorageEntry | null;
  scope: ChapterFileScope | null;
}

/** True when `piece` occurs in `text` with no letter or digit right before or after it. */
function hasWhole(text: string, piece: string): boolean {
  for (let at = text.indexOf(piece); at !== -1; at = text.indexOf(piece, at + 1)) {
    const before = text[at - 1];
    const after = text[at + piece.length];
    if ((!before || !/[\p{L}\p{N}]/u.test(before)) && (!after || !/[\p{L}\p{N}]/u.test(after))) return true;
  }
  return false;
}

/**
 * Which chapter file (if any) each video in a folder listing uses, and how. `folderWide` lets a file named only "chapters.txt" (and the
 * like) cover the folder's videos: right for a movie's own folder, not where other films or episodes sit. `episodes` matches files by the
 * videos' episode markers, for a season's folder.
 */
export function matchChapterFiles(
  children: StorageEntry[],
  { folderWide = false, episodes = false }: { folderWide?: boolean; episodes?: boolean } = {}
): ChapterFileMatch[] {
  const files = children.filter((c) => c.kind === "file");
  const chapterFiles = files
    .filter((f) => isChapterFile(f.name))
    .map((f) => ({ entry: f, prefix: (chapterFileVideoBase(f.name) ?? "").toLowerCase(), rank: FORMAT_RANK[chapterFileKind(f.name) ?? ""] ?? 9 }));
  return files
    .filter((f) => isVideoFile(f.name) && !isExtraFile(f.name) && !isBrowserFriendlyVariant(f.name))
    .map((file) => {
      const name = baseName(file.name);
      const withoutPart = baseName(withoutSplitMarker(file.name));
      const withoutLabel = baseName(splitVersionLabel(withoutSplitMarker(file.name)).rest);
      const marker = episodes ? episodeMarkerText(file.name)?.toLowerCase() : undefined;
      // How well a chapter file fits this video (lower is better), or null when it doesn't cover it.
      const fit = (prefix: string): number | null => {
        if (prefix === name) return 0;
        if (prefix === withoutPart) return 1;
        if (prefix === withoutLabel) return 2;
        if (marker && hasWhole(prefix, marker) && (withoutLabel.includes(prefix) || withoutPart.includes(prefix))) return 3;
        if (prefix === "" && folderWide) return 4;
        return null;
      };
      const candidates = chapterFiles
        .map((c) => ({ ...c, fit: fit(c.prefix) }))
        .filter((c): c is typeof c & { fit: number } => c.fit !== null)
        // Best fit first; among episode markers the longest name; then the better format, then by name.
        .sort((a, b) => a.fit - b.fit || b.prefix.length - a.prefix.length || a.rank - b.rank || a.entry.name.localeCompare(b.entry.name));
      const best = candidates[0];
      if (!best) return { file, chapterFile: null, scope: null };
      return { file, chapterFile: best.entry, scope: best.fit === 0 ? "file" : "playback" };
    });
}

type Row = {
  id: string;
  boxFileId: string;
  ownerKind: string | null;
  ownerId: string | null;
  versionLabel: string;
  partIndex: number;
  chapters: Chapter[] | null;
  chaptersSource: string | null;
};

type Parsed = { chapters: Chapter[] } | { names: string[] } | null;

/** Brings the stored chapters of this folder's videos in line with the chapter files beside them. Never throws for one bad file. */
export async function syncChapterFiles(
  provider: Pick<StorageProvider, "fetchByteRange">,
  children: StorageEntry[],
  options: { folderWide?: boolean; episodes?: boolean } = {}
): Promise<void> {
  const matches = matchChapterFiles(children, options);
  if (matches.length === 0) return;
  const byVideo = new Map(matches.map((m) => [m.file.id, m]));

  let rows: Row[];
  try {
    rows = (await db
      .select({
        id: mediaFiles.id,
        boxFileId: mediaFiles.boxFileId,
        ownerKind: mediaFiles.ownerKind,
        ownerId: mediaFiles.ownerId,
        versionLabel: mediaFiles.versionLabel,
        partIndex: mediaFiles.partIndex,
        chapters: mediaFiles.chapters,
        chaptersSource: mediaFiles.chaptersSource,
      })
      .from(mediaFiles)
      .where(and(inArray(mediaFiles.boxFileId, [...byVideo.keys()]), isNull(mediaFiles.variantOfMediaFileId)))) as Row[];
  } catch (err) {
    console.error("chapter files: reading the folder's videos:", err);
    return;
  }

  // Rows that use the same chapter file the same way, for the same playback (one version of one movie or episode), are one group.
  const groups = new Map<string, { chapterFile: StorageEntry; rows: Row[] }>();
  for (const row of rows) {
    const match = byVideo.get(row.boxFileId);
    if (!match?.chapterFile) {
      // No chapter file: if one used to provide this video's chapters, hand it back to the chapters inside the video.
      if (row.chaptersSource === "file") await clearFileChapters(row);
      continue;
    }
    const key =
      match.scope === "file" ? `${match.chapterFile.id}|row:${row.id}` : `${match.chapterFile.id}|${row.ownerKind}:${row.ownerId}|${row.versionLabel}`;
    const group = groups.get(key) ?? { chapterFile: match.chapterFile, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }

  const parsed = new Map<string, Promise<Parsed>>();
  const read = (chapterFile: StorageEntry) => {
    let p = parsed.get(chapterFile.id);
    if (!p) {
      p = readChapterFile(provider, chapterFile);
      parsed.set(chapterFile.id, p);
    }
    return p;
  };

  for (const { chapterFile, rows: groupRows } of groups.values()) {
    try {
      const contents = await read(chapterFile);
      if (!contents) continue; // unreadable or empty: the videos keep whatever they had
      const ordered = [...groupRows].sort((a, b) => a.partIndex - b.partIndex);
      if ("chapters" in contents) {
        // The times run from the start of the playback: all of them on its first part, none on the rest.
        for (const [i, row] of ordered.entries()) await storeFileChapters(row, i === 0 ? contents.chapters : []);
        continue;
      }
      // Names only: the chapters inside the video(s), in playback order, take the names in turn.
      const own: Chapter[][] = [];
      for (const row of ordered) own.push(await embeddedChapters(provider, row, children));
      if (own.every((c) => c.length === 0)) continue; // nothing to name yet: left as it is, and tried again on the next scan
      let next = 0;
      for (const [i, row] of ordered.entries()) {
        const named = own[i].map((c) => ({ ...c, title: contents.names[next++] ?? c.title }));
        await storeFileChapters(row, named);
      }
    } catch (err) {
      if (err instanceof StorageReauthRequiredError) throw err;
      console.error(`chapter file ${chapterFile.name}:`, err);
    }
  }
}

async function readChapterFile(provider: Pick<StorageProvider, "fetchByteRange">, chapterFile: StorageEntry): Promise<Parsed> {
  const size = chapterFile.sizeBytes ?? MAX_READ_BYTES;
  const bytes = await provider.fetchByteRange(chapterFile.id, 0, Math.max(0, Math.min(size, MAX_READ_BYTES) - 1));
  const text = new TextDecoder("utf-8").decode(bytes);
  const chapters = cleanChapters(parseChapterFile(chapterFile.name, text));
  if (chapters.length > 0) return { chapters };
  const names = parseChapterNames(chapterFile.name, text);
  return names ? { names } : null;
}

/**
 * The chapters inside a video, with their times: as stored when they were read from the video itself, otherwise read from it now
 * (they may not have been read yet, or a chapter file's may be stored in their place).
 */
async function embeddedChapters(provider: Pick<StorageProvider, "fetchByteRange">, row: Row, children: StorageEntry[]): Promise<Chapter[]> {
  if (row.chaptersSource === "embedded" && row.chapters) return cleanChapters(row.chapters);
  const size = children.find((c) => c.id === row.boxFileId)?.sizeBytes;
  if (!size) return [];
  const { chapters } = await probeMp4((start, end) => provider.fetchByteRange(row.boxFileId, start, end), size, { chapters: true });
  return cleanChapters(chapters);
}

async function storeFileChapters(row: Row, chapters: Chapter[]) {
  await db.update(mediaFiles).set({ chapters, chaptersSource: "file", chaptersReadAt: new Date() }).where(eq(mediaFiles.id, row.id));
}

/** Back to the video's own chapters: cleared, and marked unread so the chapter backfill reads them from the video again. */
async function clearFileChapters(row: Row) {
  await db.update(mediaFiles).set({ chapters: null, chaptersSource: null, chaptersReadAt: null }).where(eq(mediaFiles.id, row.id));
}

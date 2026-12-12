/**
 * The kinds of extra a movie can have and how Plex names them (support.plex.tv/articles/local-files-for-trailers-and-extras):
 * a file in the movie's folder named "<Name>-trailer.mp4" (the type is the suffix right before the extension), or any video inside a
 * subfolder of the movie's folder named for the type ("Trailers", "Behind The Scenes", "Deleted Scenes", "Featurettes", "Interviews",
 * "Scenes", "Shorts", "Other"). Pure; shared by the scanner and the pages.
 */

export const EXTRA_CATEGORIES = ["trailers", "behindthescenes", "deleted", "featurettes", "interviews", "scenes", "shorts", "other"] as const;
export type ExtraCategory = (typeof EXTRA_CATEGORIES)[number];

/** Section headings on a movie's page, in the order they are shown. */
export const EXTRA_LABELS: Record<ExtraCategory, string> = {
  trailers: "Trailers",
  behindthescenes: "Behind the scenes",
  deleted: "Deleted scenes",
  featurettes: "Featurettes",
  interviews: "Interviews",
  scenes: "Scenes",
  shorts: "Shorts",
  other: "Other extras",
};

/** The file-name suffix (after a hyphen, before the extension) for each type. */
const SUFFIX_CATEGORY: Record<string, ExtraCategory> = {
  trailer: "trailers",
  behindthescenes: "behindthescenes",
  deleted: "deleted",
  featurette: "featurettes",
  interview: "interviews",
  scene: "scenes",
  short: "shorts",
  other: "other",
};
const SUFFIX_TYPES = Object.keys(SUFFIX_CATEGORY).join("|");
/**
 * What may follow the type suffix before the extension and still leave it an extra: a part marker (" - pt1", "-cd2"), a resolution
 * ("- 240p"), "old" or "copy", or a {tag}/[tag]. Plex only knows the bare suffix, but a split or relabelled extra is still an extra, and
 * missing one makes it look like a part of the film.
 */
const TAIL_TOKEN = String.raw`(?:(?:cd|disc|disk|dvd|part|pt)\s*\d+|\d{3,4}p|[248]k|uhd|fhd|qhd|hd|sd|old|copy|\{[^}]*\}|\[[^\]]*\])`;
// An episode can have several of one type: "-deleted1", "-deleted2".
const SUFFIX_RE = new RegExp(`^(.*)-(${SUFFIX_TYPES})\\d*((?:[\\s._-]+${TAIL_TOKEN})*)\\s*$`, "i");
const PART_TOKEN_RE = /^(?:cd|disc|disk|dvd|part|pt)\s*0*(\d+)$/i;
/** A part marker at the end of a name: "Making Of - pt2", "Making Of_part2", "Making Of cd2". */
const TRAILING_PART_RE = /^(.*?)[\s._-]+(?:cd|disc|disk|dvd|part|pt)\s*0*(\d+)$/i;

export interface ParsedExtraFile {
  /** The type its suffix names, or null when it has none (an ordinary file, or a video in an extras subfolder). */
  category: ExtraCategory | null;
  /** What to call it: the name without type suffix, part marker and extension, any other label after it in brackets. */
  name: string;
  /** Its part number when it is one piece of a split extra ("- pt2" -> 2), else null. */
  part: number | null;
  /** An original set aside after a copy replaced it ("Teaser-trailer.old.mov", see scripts/convert-extras-box.ts): an extra, but not one to list. */
  retired: boolean;
}

/** Reads an extra's file name: "Making Of-featurette - pt2.mp4" -> featurettes, "Making Of", part 2. */
export function parseExtraFileName(fileName: string): ParsedExtraFile {
  const dot = fileName.lastIndexOf(".");
  const base = dot > 0 ? fileName.slice(0, dot) : fileName;
  let core = base;
  let category: ExtraCategory | null = null;
  let part: number | null = null;
  let retired = false;
  const labels: string[] = [];
  // "<name>.old.mp4": an original set aside beside its replacement (see scripts/convert-extras-box.ts, scripts/reencode_mp4v.py), also
  // for a file in an extras folder, which has no type suffix to carry the "old".
  const typed = SUFFIX_RE.exec(base);
  if (!typed && /\.old$/i.test(base)) return { category: null, name: base.slice(0, -4), part: null, retired: true };
  if (typed) {
    core = typed[1];
    category = SUFFIX_CATEGORY[typed[2].toLowerCase()];
    for (const [token] of typed[3].matchAll(new RegExp(TAIL_TOKEN, "gi"))) {
      const p = PART_TOKEN_RE.exec(token);
      if (p) part = Number(p[1]);
      else if (token.toLowerCase() === "old") retired = true;
      else labels.push(token);
    }
  }
  // The part marker can also come before the type ("Making Of - pt2-featurette") or be the only marker (a video in a "Featurettes" folder).
  const trailing = TRAILING_PART_RE.exec(core);
  if (trailing && trailing[1].trim()) {
    core = trailing[1];
    part ??= Number(trailing[2]);
  }
  const tidy = core.replace(/[_]+/g, " ").replace(/\s+/g, " ").replace(/[\s-]+$/, "").trim();
  if (!tidy) return { category, name: fileName, part, retired };
  return { category, name: labels.length > 0 ? `${tidy} (${labels.join(", ")})` : tidy, part, retired };
}

/** Folder names (letters only, lower case, so spacing and capitals don't matter) and their types; singular and plural both count. */
const FOLDER_CATEGORY: Record<string, ExtraCategory> = {
  trailers: "trailers",
  trailer: "trailers",
  behindthescenes: "behindthescenes",
  deletedscenes: "deleted",
  deletedscene: "deleted",
  featurettes: "featurettes",
  featurette: "featurettes",
  interviews: "interviews",
  interview: "interviews",
  scenes: "scenes",
  scene: "scenes",
  shorts: "shorts",
  short: "shorts",
  other: "other",
  extras: "other",
};

/** The type a movie-folder FILE name says it is ("Teaser-trailer.mp4" -> trailers), or null for an ordinary file. */
export function extraCategoryOfFile(fileName: string): ExtraCategory | null {
  return parseExtraFileName(fileName).category;
}

/** The type a SUBFOLDER name says its videos are ("Behind The Scenes" -> behindthescenes), or null for any other folder. */
export function extraCategoryOfFolder(folderName: string): ExtraCategory | null {
  return FOLDER_CATEGORY[folderName.toLowerCase().replace(/[^a-z]/g, "")] ?? null;
}

/** What to call an extra: its file name without the type suffix and extension ("Official Teaser-trailer.mp4" -> "Official Teaser"). */
export function extraDisplayName(fileName: string): string {
  return parseExtraFileName(fileName).name;
}

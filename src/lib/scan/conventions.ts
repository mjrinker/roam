/**
 * Parses the folder/file naming conventions the scanner expects in Box.
 * These deliberately mirror Plex's own naming conventions (see
 * support.plex.tv's "Naming and Organizing Your Movie/TV Show Files" and
 * "Local Files for Trailers and Extras" articles) so a library someone
 * already built out for Plex can be dropped into Box and scanned as-is:
 *
 *   Movies:  Movie Title (2001)/Movie Title (2001).mp4
 *            Movie Title (2001)/Movie Title (2001) {tmdb-123}.mp4
 *            Movie Title (2001)/Movie Title (2001) - pt1.mp4, - pt2.mp4, ...
 *            Movie Title (2001)/Some Trailer-trailer.mp4  (excluded, not a segment)
 *   Shows:   Show Name (2010) {tmdb-456}/Season 01/Show Name - s01e01 - Title.mp4
 *            .../Show Name - s01e01 - pt1.mp4, - pt2.mp4 (multi-part episode)
 *
 * What it covers (see plex-naming.test.ts, which holds Plex's own examples) and what it does not:
 * - Roam requires pre-converted H.264/AAC video (.mp4/.m4v/.mov) — unlike
 *   Plex, there's no server-side transcoding, so .mkv/.avi/etc. aren't
 *   scanned (see isUnplayableVideo: they are counted and reported).
 * - {tvdb-...} on a show is looked up on TMDB (find by external id); {tmdb-...}
 *   and {imdb-...} force the match to that exact title (see scanner.ts).
 * - Editions ({edition-...}) are separate titles, whether set on the folder or on
 *   files sharing one; versions are the text after "(Year)" (movieVersionLabel).
 * - Multi-episode files ("S01E05-E06", "S01E05-06", "S01E05E06") attach to every
 *   episode they span (capped at MAX_EPISODES_PER_FILE), each playing an
 *   estimated slice of the shared file (lib/scan/episode-split.ts); a
 *   standalone file for one of those numbers always wins (groupEpisodeFiles).
 * - Episode numbers also come from .plexmatch hints (plexmatch.ts) and, for
 *   date-named files, from the air date (parseEpisodeAirDate).
 */

import { extraCategoryOfFile } from "@/lib/extras/categories";
import { compareNames } from "./cursor";

const TITLE_YEAR_RE = /^(.*?)\s*\((\d{4})\)\s*$/;
const SEASON_FOLDER_RE = /season\s*0*(\d+)/i;
// "S01" or "Series 2" on their own (common in libraries Plex reads), and Plex's own name for season zero.
const SHORT_SEASON_FOLDER_RE = /^(?:s|series)[\s._-]*0*(\d+)$/i;
const SPECIALS_FOLDER_RE = /^specials?$/i;
// The episode marker: "s02e17", and the looser forms of libraries Plex reads ("S02.E17", "S02 E17", "S02_E17"). Group 3 collects every
// continuation after the first episode number: Plex's "-e19" and "-e19-e20", the bare shorthand "-19", and the glued "e19" ("s02e18e19").
const EPISODE_MARKER_RE = /s0*(\d+)[\s._-]?e0*(\d+)((?:(?:-e?|e)\d+(?=[-.\s_[]|e\d|$))*)/i;
// "1x02", for libraries that number episodes that way (not a picture size: no digit before it or after the episode number).
const X_EPISODE_RE = /(?<![\d.])0*(\d{1,2})x0*(\d{2,3})(?![\d.]*\d)(?![xp\d])/i;
const EPISODE_CONTINUATION_RE = /(?:-e?|e)(\d+)/gi;
/**
 * How many consecutive episodes one physical file may span, at most. This
 * is NOT the real sanity check — that's clampEpisodesToKnown, comparing
 * against what TMDB actually confirms exists for the season, called from
 * the scanner where that data is available (this module stays pure, no
 * network/DB access). This is only a structural backstop against a
 * pathological match (a corrupted or typo'd filename claiming a huge
 * range) turning into an attempt to allocate an enormous array — set
 * generously high since real validation happens elsewhere.
 */
export const MAX_EPISODES_PER_FILE = 100;

// Plex's split-file suffixes for a movie/episode spread across multiple
// files: "MovieName (2001) - pt1.mp4", "- cd2.mp4", "- disc1.mp4", or a
// bare "part1.mp4" with no name prefix at all. Requires a separator (or
// start-of-string) right before the keyword so this can't accidentally
// fire inside an ordinary word (e.g. "The Apartment (1960)" doesn't
// contain "part" as its own token).
const SPLIT_RE = /(?:^|[-_\s])(?:cd|disc|disk|dvd|part|pt)\s*0*(\d+)(?=[-_\s.]|$)/i;
// A parsed "episode title" that's actually just a split-file marker (see
// above) or a second episode number from a multi-episode filename
// ("s01e05-e06", "s01e05-06") — either way, it isn't a real title.
const SUPPRESSED_TITLE_RE = /^(?:(?:cd|disc|disk|dvd|part|pt)\s*0*\d+|e?0*\d+)$/i;

// {tmdb-123}, {imdb-tt0167260}, {tvdb-81547} — Plex's database-id tags.
// Accepts both the documented hyphen form and a bare-space form some tools
// emit. Global so every tag in a folder name gets stripped, even if more
// than one is present.
const ID_TAG_RE = /\{\s*(tmdb|imdb|tvdb)[-\s]+([a-z0-9]+)\s*\}/gi;
// {edition-Extended Cut} — Plex's multiple-editions tag.
const EDITION_TAG_RE = /\{\s*edition-([^}]+?)\s*\}/i;

export interface ParsedTitleFolder {
  name: string;
  year: number | null;
  /** From a {tmdb-123} tag, if present — lets the scanner skip fuzzy search entirely. */
  tmdbId: number | null;
  /** From an {imdb-tt0167260} tag, if present — resolved to a TMDB id via TMDB's find-by-external-id. */
  imdbId: string | null;
  /** From a {tvdb-81547} tag, if present (a show's TheTVDB id, resolved to TMDB's through its find endpoint). */
  tvdbId: number | null;
  /** From a directory-level {edition-...} tag, if present. */
  edition: string | null;
}

/**
 * Parses a movie/show folder name like "The Matrix (1999)" -> { name, year },
 * also stripping and extracting any {tmdb-...}/{imdb-...}/{tvdb-...} and
 * {edition-...} tags Plex recognizes in the same position.
 */
export function parseTitleFolderName(folderName: string): ParsedTitleFolder {
  let working = folderName.trim();

  let tmdbId: number | null = null;
  let imdbId: string | null = null;
  let tvdbId: number | null = null;
  working = working.replace(ID_TAG_RE, (_m, tag: string, id: string) => {
    const kind = tag.toLowerCase();
    if (kind === "tmdb" && /^\d+$/.test(id)) tmdbId = Number(id);
    else if (kind === "imdb" && /^tt\d+$/i.test(id)) imdbId = id.toLowerCase();
    else if (kind === "tvdb" && /^\d+$/.test(id)) tvdbId = Number(id);
    return " ";
  });

  let edition: string | null = null;
  working = working.replace(EDITION_TAG_RE, (_m, ed: string) => {
    edition = ed.trim();
    return " ";
  });

  working = working.replace(/\s{2,}/g, " ").trim();

  const match = TITLE_YEAR_RE.exec(working);
  if (match) {
    return { name: match[1].trim(), year: Number(match[2]), tmdbId, imdbId, tvdbId, edition };
  }
  return { name: working, year: null, tmdbId, imdbId, tvdbId, edition };
}

/**
 * The title a movie FILE names when it is not in a folder of its own ("Avatar (2009).mkv", "Blade Runner (1982) {edition-Final Cut}.mp4",
 * "Pulp Fiction (1994) - 1080p.mkv", "Avatar.mkv"): everything up to and including "(Year)" is the title, whatever follows is the version, a
 * part marker or tags. Without a year the title is what comes before the first " - ".
 */
export function parseMovieFileTitle(fileName: string): ParsedTitleFolder {
  const name = normalizeDashes(fileName.trim());
  const dot = name.lastIndexOf(".");
  const base = dot > 0 && name.length - dot <= 6 ? name.slice(0, dot) : name;
  const tags = [...base.matchAll(/\{[^}]*\}/g)].map((m) => m[0]).join(" ");
  const bare = base.replace(/\{[^}]*\}/g, " ").replace(/\s{2,}/g, " ").trim();
  const years = [...bare.matchAll(/\(\d{4}\)/g)];
  const year = years[years.length - 1];
  let head: string;
  if (year) head = bare.slice(0, year.index + year[0].length);
  else {
    const sep = bare.indexOf(" - ");
    head = (sep === -1 ? bare : bare.slice(0, sep)).replace(SPLIT_TAIL_RE, "");
  }
  return parseTitleFolderName(`${head} ${tags}`.trim());
}

const ANY_ID_TAG_RE = /\s*\{\s*(?:tmdb|imdb)[-\s]+[a-z0-9]+\s*\}/gi;

const YEAR_PAREN_RE = /\((\d{4})\)/g;

/** Rewrites (or, when missing, adds) the "(Year)" in `text`, leaving everything else alone. */
function withYear(text: string, year: number): string {
  const matches = [...text.matchAll(YEAR_PAREN_RE)];
  const last = matches[matches.length - 1];
  if (last) return text.slice(0, last.index) + `(${year})` + text.slice(last.index + last[0].length);
  return `${text.trimEnd()} (${year})`;
}

/**
 * A folder name with any {tmdb-...}/{imdb-...} tags replaced by a single
 * `{tmdb-<id>}` at the end and, when TMDB knows the release year, "(Year)"
 * corrected to it (added if the folder had none).
 */
export function folderNameWithTmdbId(folderName: string, tmdbId: number, year: number | null = null): string {
  let name = folderName.replace(ANY_ID_TAG_RE, "").trim();
  if (year) {
    // Only the part before any other {tag}, so an edition name can't be mistaken for the title.
    const brace = name.indexOf("{");
    const head = brace === -1 ? name : name.slice(0, brace);
    const rest = brace === -1 ? "" : " " + name.slice(brace);
    name = withYear(head.trimEnd(), year) + rest;
  }
  return `${name} {tmdb-${tmdbId}}`;
}

/**
 * A movie file's name with any existing tmdb/imdb tag replaced by
 * `{tmdb-<id>}`, placed right after "(Year)" (Plex's position, so a
 * trailing "- pt1" or "- Browser-friendly" suffix still parses and a
 * variant still round-trips to its original). Without a year it goes
 * before the first " - " suffix, else before the extension. A known
 * TMDB `year` corrects the "(Year)" (or adds one at that spot).
 */
export function fileNameWithTmdbId(fileName: string, tmdbId: number, year: number | null = null): string {
  const dot = fileName.lastIndexOf(".");
  const ext = dot > 0 ? fileName.slice(dot) : "";
  let base = (dot > 0 ? fileName.slice(0, dot) : fileName).replace(ANY_ID_TAG_RE, "");
  const tag = ` {tmdb-${tmdbId}}`;
  let found = /\(\d{4}\)/.exec(base);
  if (year) {
    if (found) {
      base = base.slice(0, found.index) + `(${year})` + base.slice(found.index + found[0].length);
    } else {
      const sep = base.indexOf(" - ");
      const at = sep === -1 ? base.length : sep;
      base = base.slice(0, at) + ` (${year})` + base.slice(at);
    }
    found = /\(\d{4}\)/.exec(base);
  }
  let at: number;
  if (found) at = found.index + found[0].length;
  else {
    const sep = base.indexOf(" - ");
    at = sep === -1 ? base.length : sep;
  }
  return base.slice(0, at) + tag + base.slice(at) + ext;
}

/** Parses "Season 01", "Season 1" -> 1. Returns null if it doesn't match. */
export function parseSeasonFolderName(folderName: string): number | null {
  const name = folderName.trim();
  // Plex files "specials" under season zero, in a folder named Season 00 or Specials.
  if (SPECIALS_FOLDER_RE.test(name)) return 0;
  const match = SEASON_FOLDER_RE.exec(name) ?? SHORT_SEASON_FOLDER_RE.exec(name);
  return match ? Number(match[1]) : null;
}

/** A file-level {edition-...} tag, e.g. "MovieName.1080p {edition-Blu-ray Release}.mp4". */
export function parseEditionTag(fileName: string): string | null {
  const match = EDITION_TAG_RE.exec(fileName);
  return match ? match[1].trim() : null;
}

export interface ParsedEpisodeFile {
  season: number;
  /** The first (or only) episode number — kept for callers that only ever cared about one. */
  episode: number;
  /** Every episode number this file spans, in order. `[episode]` for an ordinary single-episode file. */
  episodes: number[];
  name: string | null;
  /** The resolution label in the name ("1080p"), or "" when it has none. */
  version: string;
}

/**
 * The episode numbers a multi-episode continuation blob (regex group 3,
 * e.g. "-E06-E07" or "-06") spans, starting from `start` — or just
 * `[start]` if the blob is empty, invalid, or spans more than
 * MAX_EPISODES_PER_FILE. Two encodings, both from Plex's own convention:
 *   - a SINGLE token — bare "-06" or explicit "-E06", doesn't matter which
 *     — is shorthand for "through episode NN" (an inclusive range end),
 *     not "and also episode NN"; it needs no consecutiveness check of its
 *     own beyond simply being greater than `start`.
 *   - MULTIPLE explicit "-e?NN" tokens each name the NEXT episode, and
 *     each one must be exactly consecutive ("-E06-E07" from a start of 5
 *     means 5,6,7) — this is what actually needs the strict check, so a
 *     stray non-consecutive tag (e.g. "-E06-E09") isn't silently treated
 *     as a valid range.
 */
function expandEpisodeRange(start: number, continuationBlob: string): number[] {
  const tokens = [...continuationBlob.matchAll(EPISODE_CONTINUATION_RE)].map((m) => Number(m[1]));
  if (tokens.length === 0) return [start];

  let end: number;
  let validSequence: boolean;
  if (tokens.length === 1) {
    // Single token, either form: an inclusive range end, not a strict
    // "next consecutive integer" — "-E06" straight after "E01" means
    // "episodes 1 through 6", exactly like the bare "-06" shorthand does.
    end = tokens[0];
    validSequence = end > start;
  } else {
    const sequence = [start, ...tokens];
    validSequence = sequence.every((v, i) => i === 0 || v === sequence[i - 1] + 1);
    end = tokens[tokens.length - 1];
  }
  if (!validSequence || end - start + 1 > MAX_EPISODES_PER_FILE) return [start];

  return Array.from({ length: end - start + 1 }, (_, i) => start + i);
}

/**
 * Parses "S01E01 - Pilot.mp4" -> { season: 1, episode: 1, episodes: [1], name: "Pilot" },
 * or a multi-episode file "S01E05-E06 - Title.mp4" ->
 * { season: 1, episode: 5, episodes: [5, 6], name: "Title" }.
 */
export function parseEpisodeFileName(fileName: string): ParsedEpisodeFile | null {
  // A resolution label ("Show - s01e01 - 1080p") is not part of the episode's title.
  const { label: version, rest } = splitVersionLabel(normalizeDashes(fileName.trim()));
  const base = rest.replace(/\.[A-Za-z0-9]{1,5}$/, "");
  const marker = EPISODE_MARKER_RE.exec(base);
  let season: number;
  let episode: number;
  let episodes: number[];
  let after: string;
  if (marker) {
    season = Number(marker[1]);
    episode = Number(marker[2]);
    episodes = expandEpisodeRange(episode, marker[3] ?? "");
    // A continuation that isn't a real range (a year, a typo) is not part of the marker: the text after the first number stays the title's.
    const used = episodes.length > 1 || !marker[3] ? marker[0].length : marker[0].length - marker[3].length;
    after = base.slice(marker.index + used);
  } else {
    const x = X_EPISODE_RE.exec(base);
    if (!x) return null;
    season = Number(x[1]);
    episode = Number(x[2]);
    episodes = [episode];
    after = base.slice(x.index + x[0].length);
  }
  // A title only when a dash sets it off; anything else after the marker ("Show.S02E17.720p.mkv") is optional info, and bracketed info is ignored (Plex: put info you want ignored in brackets).
  const titled = /^\s*-\s*(.+?)\s*$/.exec(after.replace(/\s*\[[^\]]*\]/g, ""));
  let name = titled?.[1]?.trim() || null;
  if (name && SUPPRESSED_TITLE_RE.test(name)) name = null;
  return { season, episode, episodes, name, version };
}

/**
 * The episode marker exactly as the file name writes it: "Show - S01E03 - Pilot.mp4" -> "S01E03", "s01e05-e06 - Two.mp4" -> "s01e05-e06",
 * "Show 1x03.mp4" -> "1x03"; null when the name has none. A continuation that isn't a real range is left off, as parseEpisodeFileName does.
 */
export function episodeMarkerText(fileName: string): string | null {
  const base = splitVersionLabel(normalizeDashes(fileName.trim())).rest.replace(/\.[A-Za-z0-9]{1,5}$/, "");
  const marker = EPISODE_MARKER_RE.exec(base);
  if (marker) {
    const episodes = expandEpisodeRange(Number(marker[2]), marker[3] ?? "");
    const used = episodes.length > 1 || !marker[3] ? marker[0].length : marker[0].length - marker[3].length;
    return marker[0].slice(0, used);
  }
  return X_EPISODE_RE.exec(base)?.[0] ?? null;
}

/**
 * A date-based episode's air date from its name ("Show - 2011-11-15 - Guest.mp4", "Show - 15-11-2011.mp4"; dashes, periods or spaces between the
 * parts, year first or last as Plex allows), as "YYYY-MM-DD", or null when the name has none (or an impossible one). Names that carry an
 * s01e01 marker are numbered by it and never read as dated.
 */
export function parseEpisodeAirDate(fileName: string): string | null {
  const base = normalizeDashes(fileName).replace(/\.[A-Za-z0-9]{1,5}$/, "");
  if (EPISODE_MARKER_RE.test(base)) return null;
  const iso = /(?<!\d)((?:19|20)\d{2})[-. ](\d{2})[-. ](\d{2})(?!\d)/.exec(base);
  const dmy = iso ? null : /(?<!\d)(\d{2})[-. ](\d{2})[-. ]((?:19|20)\d{2})(?!\d)/.exec(base);
  const [y, m, d] = iso ? [iso[1], iso[2], iso[3]] : dmy ? [dmy[3], dmy[2], dmy[1]] : [null, null, null];
  if (!y || !m || !d) return null;
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (date.getUTCFullYear() !== Number(y) || date.getUTCMonth() !== Number(m) - 1 || date.getUTCDate() !== Number(d)) return null;
  return `${y}-${m}-${d}`;
}

/** Plex's examples are written with en and em dashes between the parts of a name; they mean the plain hyphen. */
export function normalizeDashes(text: string): string {
  return text.replace(/[\u2013\u2014]/g, "-");
}

/**
 * Given the files directly inside a movie or episode folder, returns them
 * ordered into playback segments. A file matching Plex's split-file suffix
 * (partN/ptN/cdN/discN/diskN/dvdN) is ordered by N; anything else falls
 * back to alphabetical order. A single video file simply becomes part
 * index 0.
 */
export function orderMediaSegments<T extends { name: string }>(files: T[]): T[] {
  return [...files].sort((a, b) => {
    const aPart = SPLIT_RE.exec(a.name)?.[1];
    const bPart = SPLIT_RE.exec(b.name)?.[1];
    if (aPart && bPart) return Number(aPart) - Number(bPart);
    if (aPart) return -1;
    if (bPart) return 1;
    return a.name.localeCompare(b.name);
  });
}

export interface EpisodeFileGroup<T> {
  files: T[];
  /** True if this group's files are a multi-episode file (e.g. "S01E05-E06") claiming this episode number. */
  combined: boolean;
}

/**
 * Narrows a parsed multi-episode span down to the CONTIGUOUS prefix TMDB
 * actually confirms exists for this season, when that's known. A file's
 * naming convention alone has no real upper bound — a typo, or a season
 * that's shorter than the file claims, would otherwise create synthetic
 * episode rows for numbers that don't exist. `knownEpisodeNumbers` should
 * be null when the season's real episode list isn't available yet (show
 * not matched to TMDB, or the lookup failed this pass) — in that case the
 * span is trusted as-is (bounded only by MAX_EPISODES_PER_FILE's
 * structural backstop) rather than guessing wrong from no information;
 * this self-corrects on a later scan once TMDB data does arrive, since
 * grouping is recomputed every pass, never stamped as "already resolved".
 *
 * Falls back to just the first episode if even the confirmed prefix is
 * too short to be a real multi-episode span (fewer than 2 episodes) —
 * same fallback as an invalid range.
 */
export function clampEpisodesToKnown(
  episodes: number[],
  knownEpisodeNumbers: Set<number> | null
): number[] {
  if (!knownEpisodeNumbers || episodes.length < 2) return episodes;
  let prefixLength = 0;
  while (prefixLength < episodes.length && knownEpisodeNumbers.has(episodes[prefixLength])) {
    prefixLength++;
  }
  return prefixLength >= 2 ? episodes.slice(0, prefixLength) : [episodes[0]];
}

/**
 * Groups a season folder's video files by episode number, so multi-part
 * episodes (S01E01 - part1.mp4 / part2.mp4) collapse into one episode with
 * ordered segments instead of one row overwriting another, and multi-episode
 * files (S01E05-E06) attach to every episode number they span. Files that
 * don't match the SxxExx convention are dropped (same as the scanner
 * silently skipping them file-by-file previously).
 *
 * A standalone single-episode file always wins over a combined file's claim
 * on the same episode number — e.g. a lone "S01E05.mp4" alongside a
 * combined "S01E05-E06.mp4" means episode 5 plays only the standalone file,
 * and episode 6 plays the combined file whole (the split pass in
 * episode-split.ts sees the owner mismatch and leaves it untrimmed).
 * Combined files sharing the exact same episode span (e.g. two parts of the
 * same "S01E05-E06 - pt1/pt2") group together as one multi-part block.
 * When two DIFFERENT spans claim the same episode number, the lowest
 * starting episode wins, then the shortest span, then string order — some
 * deterministic choice has to be made, and this one is stable across scans.
 *
 * `knownEpisodeNumbers` — the season's real episode numbers per TMDB, when
 * available — narrows each file's parsed span via clampEpisodesToKnown
 * before grouping, so a file claiming more episodes than the season
 * actually has doesn't create rows for numbers that don't exist.
 */
export function groupEpisodeFiles<T extends { name: string }>(
  files: T[],
  knownEpisodeNumbers: Set<number> | null = null,
  // Numbers a file by something other than its name (a .plexmatch hint, an air date); null leaves it to the name.
  override?: (file: T) => ParsedEpisodeFile | null
): Map<number, EpisodeFileGroup<T>> {
  const singles = new Map<number, T[]>();
  const combos = new Map<number, Map<string, T[]>>();
  for (const file of files) {
    const parsed = override?.(file) ?? parseEpisodeFileName(file.name);
    if (!parsed) continue;
    const episodes = clampEpisodesToKnown(parsed.episodes, knownEpisodeNumbers);
    if (episodes.length === 1) {
      const list = singles.get(parsed.episode) ?? [];
      list.push(file);
      singles.set(parsed.episode, list);
    } else {
      const key = episodes.join("-");
      for (const ep of episodes) {
        const bySpan = combos.get(ep) ?? new Map<string, T[]>();
        const list = bySpan.get(key) ?? [];
        list.push(file);
        bySpan.set(key, list);
        combos.set(ep, bySpan);
      }
    }
  }

  const allEpisodeNumbers = new Set<number>([...singles.keys(), ...combos.keys()]);
  const out = new Map<number, EpisodeFileGroup<T>>();
  for (const ep of [...allEpisodeNumbers].sort((a, b) => a - b)) {
    const standalone = singles.get(ep);
    if (standalone) {
      out.set(ep, { files: orderMediaSegments(standalone), combined: false });
      continue;
    }
    const spans = combos.get(ep)!;
    const bestKey = [...spans.keys()].sort(
      (a, b) =>
        Number(a.split("-")[0]) - Number(b.split("-")[0]) ||
        a.split("-").length - b.split("-").length ||
        a.localeCompare(b)
    )[0];
    out.set(ep, { files: orderMediaSegments(spans.get(bestKey)!), combined: true });
  }
  return out;
}

// ── Resolution versions ──────────────────────────────────────────────────
// Plex's multiple-versions naming: the same movie (or episode) saved more than once, each file's name carrying a " - <label>" segment:
//   Movie (2020)/Movie (2020) - 1080p.mp4, Movie (2020) - 4K.mp4 (and "- 4K - pt1.mp4" when a version is split)
//   Season 01/Show - s01e01 - 720p.mp4, Show - s01e01 - 1080p.mp4
// Only a segment that STARTS with a resolution word counts as a version label ("1080p", "4K", "UHD", "720p BluRay"), so an episode's
// title ("Show - s01e01 - Pilot") is never mistaken for one. When a name has two ("Movie (2020) - 480p - 144p.mp4"), the last is the label.

const VERSION_LABEL_RE = /^(?:\d{3,4}p|[248]k|uhd|fhd|qhd|hd|sd)(?:\s+\S.*)?$/i;

/** A file name with its resolution label taken out: the label as normalized (lower case, single spaces), or "" when it has none. */
export function splitVersionLabel(fileName: string): { label: string; rest: string } {
  const dot = fileName.lastIndexOf(".");
  const ext = dot > 0 ? fileName.slice(dot) : "";
  const base = dot > 0 ? fileName.slice(0, dot) : fileName;
  const parts = base.split(/\s+-\s+/);
  // Never the first segment: that is the title itself. With several, the last is this file's own: a smaller copy made from a version
  // keeps that version's label before its own ("Movie (2020) - 480p - 144p.mp4" is the 144p made from the 480p).
  for (let i = parts.length - 1; i >= 1; i--) {
    if (VERSION_LABEL_RE.test(parts[i].trim())) {
      const rest = parts.filter((_, j) => j !== i).join(" - ");
      return { label: parts[i].trim().toLowerCase().replace(/\s+/g, " "), rest: rest + ext };
    }
  }
  return { label: "", rest: fileName };
}

/**
 * What tells one file of a movie from another: Plex's "Movie (2020) - ArbitraryText.ext" (the text is anything useful to the owner: "1080p",
 * "hevc", "mobile", "Theatrical"), also written with dots ("Movie (2020).1080p.h264 {edition-Cut}.mp4"). It is the text after "(Year)", without
 * {tags}, a part marker or brackets, lower case with single spaces; "" for the plain file. A name with no "(Year)" can only be told apart
 * by a resolution word, as before.
 */
export function movieVersionLabel(fileName: string): string {
  // A resolution segment ("- 1080p", "- 4K - pt2") is the label, as it always was.
  const resolution = splitVersionLabel(fileName).label;
  if (resolution) return resolution;
  const name = normalizeDashes(fileName);
  const dot = name.lastIndexOf(".");
  const base = (dot > 0 && name.length - dot <= 6 ? name.slice(0, dot) : name).replace(/\{[^}]*\}/g, " ");
  const years = [...base.matchAll(/\(\d{4}\)/g)];
  const year = years[years.length - 1];
  if (!year) return splitVersionLabel(fileName).label;
  const tail = base
    .slice(year.index + year[0].length)
    .replace(SPLIT_TAIL_RE, "")
    .replace(/[[\]()]/g, " ");
  const label = tail.replace(/[\s._-]+/g, " ").trim().toLowerCase();
  // A bare part marker ("pt1", "cd2") is the order of the parts, not a version.
  return /^(?:cd|disc|disk|dvd|part|pt)\s*\d+$/.test(label) ? "" : label;
}

/**
 * The version label of each file of one movie (or edition). Text that isn't a resolution only tells versions apart when there is more than one
 * kind of it: a folder whose files all say "- full" (or none says anything) has one version, not one called "full".
 */
export function movieVersionLabeler(files: { name: string }[]): (fileName: string) => string {
  const raw = new Map(files.map((f) => [f.name, movieVersionLabel(f.name)]));
  const plainish = new Set([...raw].filter(([name]) => !splitVersionLabel(name).label).map(([, label]) => label));
  return (fileName) => {
    const label = raw.get(fileName) ?? movieVersionLabel(fileName);
    return !splitVersionLabel(fileName).label && plainish.size <= 1 ? "" : label;
  };
}

/** Groups a movie folder's files by version (see movieVersionLabeler), plain first; each group is all the parts of one version. */
export function groupMovieVersions<T extends { name: string }>(files: T[]): Map<string, T[]> {
  const labelOf = movieVersionLabeler(files);
  const groups = new Map<string, T[]>();
  for (const file of files) {
    const label = labelOf(file.name);
    groups.set(label, [...(groups.get(label) ?? []), file]);
  }
  return new Map([...groups.entries()].sort(([a], [b]) => (a === "" ? -1 : b === "" ? 1 : a.localeCompare(b))));
}

/** The resolution label in a file's name ("1080p", "4k"), or "" when it names none. */
export function versionLabelOf(fileName: string): string {
  return splitVersionLabel(fileName).label;
}

/** Groups files by their resolution label ("" first, then the rest in name order); each group is still all the parts of one version. */
export function groupByVersion<T extends { name: string }>(files: T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const file of files) {
    const label = versionLabelOf(file.name);
    const list = groups.get(label) ?? [];
    list.push(file);
    groups.set(label, list);
  }
  return new Map([...groups.entries()].sort(([a], [b]) => (a === "" ? -1 : b === "" ? 1 : a.localeCompare(b))));
}

/** A rough height in pixels for a label ("4k" -> 2160), used to order versions before they have been probed. */
export function labelHeightHint(label: string): number | null {
  const m = /^(\d{3,4})p/.exec(label);
  if (m) return Number(m[1]);
  const k = /^([248])k/.exec(label);
  if (k) return k[1] === "2" ? 1440 : k[1] === "4" ? 2160 : 4320;
  if (/^uhd/.test(label)) return 2160;
  if (/^(fhd)/.test(label)) return 1080;
  if (/^qhd/.test(label)) return 1440;
  if (/^hd/.test(label)) return 720;
  if (/^sd/.test(label)) return 480;
  return null;
}

/**
 * A resolution name for a picture size. Widescreen films are often cropped (1920x800 is still "1080p"), so the width decides as much as the height.
 */
export function resolutionName(width: number | null, height: number | null): string | null {
  if (!width && !height) return null;
  const effective = Math.max(height ?? 0, Math.round(((width ?? 0) * 9) / 16));
  if (effective >= 4000) return "8K";
  if (effective >= 2000) return "4K";
  if (effective >= 1300) return "1440p";
  if (effective >= 1000) return "1080p";
  if (effective >= 680) return "720p";
  if (effective >= 540) return "576p";
  if (effective >= 400) return "480p";
  if (effective >= 300) return "360p";
  if (effective >= 200) return "240p";
  return "144p";
}

const SPLIT_TAIL_RE = /(\s+-\s+(?:cd|disc|disk|dvd|part|pt)\s*0*\d+)$/i;

/** A file name without its trailing part marker: "Movie (2020) - pt2.mp4" -> "Movie (2020).mp4" (a name with no marker is returned as it is). */
export function withoutSplitMarker(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  const ext = dot > 0 ? fileName.slice(dot) : "";
  const base = dot > 0 ? fileName.slice(0, dot) : fileName;
  const tail = SPLIT_TAIL_RE.exec(base);
  return tail ? base.slice(0, tail.index) + ext : fileName;
}

/**
 * A file name with a resolution label added in Plex's place: before a trailing " - pt1" (so the parts of one version stay together),
 * else at the end of the name. "Movie (2020).mp4" -> "Movie (2020) - 1080p.mp4"; "Show - s01e01 - Pilot - pt2.mp4" -> "Show - s01e01 - Pilot - 720p - pt2.mp4".
 * A name that already has a label is returned as it is.
 */
export function withVersionLabel(fileName: string, label: string): string {
  if (splitVersionLabel(fileName).label !== "") return fileName;
  const dot = fileName.lastIndexOf(".");
  const ext = dot > 0 ? fileName.slice(dot) : "";
  const base = dot > 0 ? fileName.slice(0, dot) : fileName;
  const tail = SPLIT_TAIL_RE.exec(base);
  if (tail) return `${base.slice(0, tail.index)} - ${label}${tail[1]}${ext}`;
  return `${base} - ${label}${ext}`;
}

const VIDEO_EXTENSIONS = new Set([".mp4", ".m4v", ".mov"]);

export function isVideoFile(fileName: string): boolean {
  const dot = fileName.lastIndexOf(".");
  if (dot === -1) return false;
  return VIDEO_EXTENSIONS.has(fileName.slice(dot).toLowerCase());
}

/**
 * Video formats Plex plays (it transcodes) that a browser can't: a library from Plex is full of them. Roam plays MP4, M4V and MOV with
 * H.264/AAC, so these are skipped with a note, and can be converted (see the remux scripts) to be played.
 */
const UNPLAYABLE_VIDEO_EXTENSIONS = new Set([".mkv", ".avi", ".wmv", ".ts", ".m2ts", ".mts", ".flv", ".mpg", ".mpeg", ".vob", ".divx", ".ogm", ".asf", ".rm", ".rmvb", ".3gp"]);

export function isUnplayableVideo(fileName: string): boolean {
  const dot = fileName.lastIndexOf(".");
  return dot !== -1 && UNPLAYABLE_VIDEO_EXTENSIONS.has(fileName.slice(dot).toLowerCase());
}

const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic", ".heif"]);

/** A picture Roam shows in a photo library (HEIC and HEIF are shown through Box's own preview). */
export function isImageFile(fileName: string): boolean {
  const dot = fileName.lastIndexOf(".");
  if (dot === -1) return false;
  return IMAGE_EXTENSIONS.has(fileName.slice(dot).toLowerCase());
}

/**
 * A movie folder's video files are otherwise all treated as playback
 * segments of the same movie (there's no per-file naming convention like
 * shows have) — without this, a "Trailer-trailer.mp4" sitting alongside
 * the real movie file gets appended to it as if it were another part.
 * Also applied to episode files for the same reason (a "-deleted.mp4"
 * scene would otherwise look like an episode's real segment).
 *
 * Plex also supports extras organized into subfolders (e.g. "Trailers/",
 * "Behind The Scenes/") rather than filename suffixes — those need no
 * separate handling here, since the scanner only ever lists *files*
 * directly inside a movie/season folder, never recursing into subfolders,
 * so an extras subfolder is already invisible to it.
 */
export function isExtraFile(fileName: string): boolean {
  // Plex's "Name-trailer.mp4" suffix, also when a part marker or label follows it ("Name-featurette - pt1.mp4"): see extras/categories.
  return extraCategoryOfFile(fileName) !== null;
}

// ── Remuxed audio variants ───────────────────────────────────────────────
// A remuxed copy of a file whose audio codec browsers can't play (see
// remux/). Lives next to the original in the same Box folder, named
// "<original base name>.<remuxed audio codec>.<ext>" — e.g.
// "Austenland (2013).mp4" -> "Austenland (2013).aac.mp4". Matched as a
// literal tag immediately before the extension (titles can contain dots,
// so nothing looser than that is safe).

export const VARIANT_CODEC_TAG = "aac";
const VARIANT_SUFFIX = `.${VARIANT_CODEC_TAG}`;

function variantTagIndex(fileName: string): number {
  const dot = fileName.lastIndexOf(".");
  if (dot === -1) return -1;
  const base = fileName.slice(0, dot);
  // Must leave a non-empty original base name behind.
  return base.length > VARIANT_SUFFIX.length && base.toLowerCase().endsWith(VARIANT_SUFFIX)
    ? base.length - VARIANT_SUFFIX.length
    : -1;
}

export function isBrowserFriendlyVariant(fileName: string): boolean {
  return variantTagIndex(fileName) !== -1;
}

/** The original file's name (exact round-trip of `variantFileName`); unchanged if not a variant. */
export function stripVariantSuffix(fileName: string): string {
  const idx = variantTagIndex(fileName);
  if (idx === -1) return fileName;
  return fileName.slice(0, idx) + fileName.slice(fileName.lastIndexOf("."));
}

export function variantFileName(originalFileName: string): string {
  const dot = originalFileName.lastIndexOf(".");
  if (dot === -1) return originalFileName + VARIANT_SUFFIX;
  return originalFileName.slice(0, dot) + VARIANT_SUFFIX + originalFileName.slice(dot);
}

// ── Audiobooks ───────────────────────────────────────────────────────────
// Layout: <Author>/<Book (Year)>/files, optionally <Author>/<Series>/<Book>.
// A book's audio files (or its CD1/CD2 subfolders' files) play as one
// continuous timeline, exactly like a split movie.

const AUDIO_EXTENSIONS = new Set([".m4b", ".m4a", ".mp3"]);

export function isAudioFile(fileName: string): boolean {
  const dot = fileName.lastIndexOf(".");
  if (dot === -1) return false;
  return AUDIO_EXTENSIONS.has(fileName.slice(dot).toLowerCase());
}

/**
 * Orders a book's audio files into playback parts. Explicit split suffixes
 * (part/pt/cd/disc N) win; everything else compares numerically-aware, so
 * "Chapter 2" sorts before "Chapter 10" (plain localeCompare wouldn't).
 */
export function orderAudioParts<T extends { name: string }>(files: T[]): T[] {
  return [...files].sort((a, b) => {
    const aPart = SPLIT_RE.exec(a.name)?.[1];
    const bPart = SPLIT_RE.exec(b.name)?.[1];
    if (aPart && bPart && Number(aPart) !== Number(bPart)) return Number(aPart) - Number(bPart);
    if (aPart && !bPart) return -1;
    if (!aPart && bPart) return 1;
    return compareNames(a.name, b.name);
  });
}

const DISC_FOLDER_RE = /^(?:cd|disc|disk|dvd|part|pt)[\s._-]*0*(\d+)(?:[\s._-].*)?$/i;

/** "CD1", "Disc 2", "Part 03", "Disk_1 - Chapters 1-10" → the disc number; anything else → null. */
export function parseDiscFolderNumber(folderName: string): number | null {
  const match = DISC_FOLDER_RE.exec(folderName.trim());
  return match ? Number(match[1]) : null;
}

export function isDiscFolderName(folderName: string): boolean {
  return parseDiscFolderNumber(folderName) !== null;
}

/**
 * Flattens a book split across disc/part subfolders into one ordered file
 * list: loose files first, then each disc folder in disc-number order (name
 * as the tiebreak), files within each ordered by orderAudioParts.
 */
export function orderBookParts<T extends { name: string }>(
  looseFiles: T[],
  discFolders: { name: string; files: T[] }[]
): T[] {
  const discs = [...discFolders].sort(
    (a, b) =>
      (parseDiscFolderNumber(a.name) ?? 0) - (parseDiscFolderNumber(b.name) ?? 0) ||
      compareNames(a.name, b.name)
  );
  return [...orderAudioParts(looseFiles), ...discs.flatMap((d) => orderAudioParts(d.files))];
}

export interface ParsedBookFolder {
  name: string;
  year: number | null;
  /** From a "Book 3 - " / "03 - " prefix, leading zeros stripped ("03" → "3", "1.5" kept). */
  seriesPosition: string | null;
  /** From a Plex-style {asin-B0XXXXXXXX} tag, which skips fuzzy matching. */
  asin: string | null;
  /** Narrator(s) from a trailing "[Narrator Name]" tag; empty if there is none. */
  narrators: string[];
}

const ASIN_TAG_RE = /\{asin-([A-Z0-9]{10})\}/i;
const BOOK_POSITION_RE = /^(?:(book|vol(?:ume)?\.?|#)\s*)?(\d+(?:\.\d+)?)\s*[-–—.:]\s*(?=\S)/i;

// Bracketed tags that aren't narrators: "[Unabridged]", "[2016]", "[HQ]", "[m4b]" …
const NOT_A_NARRATOR_RE =
  /^(?:un)?abridged$|^audiobook$|^audio$|^hq$|^hd$|^m4b$|^m4a$|^mp3$|^flac$|^complete$|^full cast$|^dramatized(?: adaptation)?$|^\d[\d\s.:-]*$/i;
const NARRATOR_NAME_RE = /^\p{L}[\p{L}\p{M}.'\u2019 -]{1,60}$/u;
const TRAILING_SPLIT_RE = /\s*[-_.]?\s*(?:cd|disc|disk|part|pt)\s*0*\d+\s*$/i;

/**
 * Reads a trailing "[Narrator Name]" (or "[Read by A & B]") from a folder or
 * file base name (no extension), returning the name without it. Several
 * narrators may be separated by commas, "&", "and" or ";". Anything in
 * brackets that doesn't look like a person (years, "Unabridged", format
 * tags) is left alone.
 */
export function parseNarratorTag(baseName: string): { rest: string; narrators: string[] } | null {
  // "Title [Narrator] - pt2": look past a trailing split marker.
  const split = TRAILING_SPLIT_RE.exec(baseName);
  const body = split ? baseName.slice(0, split.index) : baseName;

  const match = /^(.*\S)\s*\[([^\]]+)\]\s*$/.exec(body);
  if (!match) return null;

  const raw = match[2].trim().replace(/^(?:narrated by|read by|narrator:?)\s+/i, "");
  const narrators = raw
    .split(/\s*(?:,|;|&|\band\b)\s*/i)
    .map((n) => n.trim())
    .filter(Boolean);
  if (
    narrators.length === 0 ||
    !narrators.every((n) => NARRATOR_NAME_RE.test(n) && !NOT_A_NARRATOR_RE.test(n))
  ) {
    return null;
  }
  // Keep a split marker that followed the tag with the remainder.
  return { rest: match[1].trim() + (split ? baseName.slice(split.index) : ""), narrators };
}

/**
 * The narrator a book's files name, e.g. "Project Hail Mary [Ray Porter].m4b".
 * Takes the most common tag across the files (ties go to the first), then
 * falls back to `fallback` (typically the folder name's tag).
 */
export function extractNarratorHint(fileNames: string[], fallback: string[] = []): string[] | null {
  const counts = new Map<string, { narrators: string[]; count: number }>();
  for (const fileName of fileNames) {
    const dot = fileName.lastIndexOf(".");
    const tag = parseNarratorTag(dot > 0 ? fileName.slice(0, dot) : fileName);
    if (!tag) continue;
    const key = tag.narrators.join("|").toLowerCase();
    const entry = counts.get(key) ?? { narrators: tag.narrators, count: 0 };
    entry.count++;
    counts.set(key, entry);
  }
  let best: { narrators: string[]; count: number } | null = null;
  for (const entry of counts.values()) if (!best || entry.count > best.count) best = entry;
  if (best) return best.narrators;
  return fallback.length > 0 ? fallback : null;
}

/** Parses "Book 1 - The Way of Kings (2010) {asin-B003P2WO5E}" into its parts. */
export function parseBookFolderName(folderName: string): ParsedBookFolder {
  let name = folderName.trim();

  let asin: string | null = null;
  const asinMatch = ASIN_TAG_RE.exec(name);
  if (asinMatch) {
    asin = asinMatch[1].toUpperCase();
    name = name.replace(ASIN_TAG_RE, "").trim();
  }

  // A "(2010)" year and a "[Narrator]" tag can trail the name in either order.
  let year: number | null = null;
  let narrators: string[] = [];
  for (let i = 0; i < 3; i++) {
    const yearMatch = /\s*\((\d{4})\)\s*$/.exec(name);
    if (yearMatch && year === null) {
      year = Number(yearMatch[1]);
      name = name.slice(0, yearMatch.index).trim();
      continue;
    }
    const tag = parseNarratorTag(name);
    if (tag && narrators.length === 0) {
      narrators = tag.narrators;
      name = tag.rest;
      continue;
    }
    break;
  }

  let seriesPosition: string | null = null;
  const posMatch = BOOK_POSITION_RE.exec(name);
  // Without an explicit "Book"/"Vol"/"#" prefix, only treat a short number
  // as a position, so a title like "1984 - Special Edition" isn't mangled.
  if (posMatch && (posMatch[1] || posMatch[2].split(".")[0].length <= 3)) {
    seriesPosition = posMatch[2].replace(/^0+(?=\d)/, "");
    name = name.slice(posMatch[0].length).trim();
  }

  return { name: name || folderName.trim(), year, seriesPosition, asin, narrators };
}

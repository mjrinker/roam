/**
 * Chapter files that sit beside a movie or episode. All plain text:
 *
 * - `.chapters.xml`: Matroska chapter XML (what mkvtoolnix and MKVToolNix GUI export; the one format with a standard).
 * - `.chapters.txt`: the OGM "simple" format (CHAPTER01=00:00:00.000 / CHAPTER01NAME=Opening); one chapter per line, a time then a
 *   title ("00:00 Opening", "1:02:30 The chase"), the way a YouTube description lists them; FFmetadata (below); or just the chapters'
 *   names, one per line, which name the chapters inside the video in order.
 * - `.chapters.vtt`: WebVTT, with each cue's start as the chapter's time and its text as the title.
 * - `.ffmetadata.txt` / `.metadata.txt`: FFmetadata, what `ffmpeg -f ffmetadata` writes (";FFMETADATA1", then [CHAPTER] sections).
 *
 * Any of them may be named for a video ("The Matrix (1999).chapters.xml"), for the start of videos' names ("The Matrix (1999)
 * {edition-Director's Cut}.chapters.txt" covers every version and part of that edition), or not named at all ("chapters.txt", for the
 * whole folder). lib/scan/chapter-files decides which file a video uses.
 *
 * These files are untrusted text: input size and chapter count are capped, and a file that doesn't parse gives nothing.
 */

export interface RawChapter {
  title: string;
  startSeconds: number;
}

const MAX_CHARS = 256 * 1024;
export const MAX_CHAPTERS = 500;
const MAX_TITLE = 120;

/** "[<name>.]chapters.xml|txt|vtt", "[<name>.]ffmetadata.txt", "[<name>.]metadata.txt". */
const CHAPTER_FILE = /^(?:(.*)\.)?(chapters\.(?:xml|txt|vtt)|ffmetadata\.txt|metadata\.txt)$/i;

export type ChapterFileKind = "xml" | "vtt" | "txt" | "ffmetadata";

/** True for a file name that is a chapter file. */
export const isChapterFile = (fileName: string) => CHAPTER_FILE.test(fileName);

/**
 * "Movie (2020).chapters.xml" -> "Movie (2020)": the name in front of the chapter file's own name, which is the video (or start of the
 * videos' names) it is for; "" for a file named only "chapters.txt" and the like; null if not a chapter file.
 */
export function chapterFileVideoBase(fileName: string): string | null {
  const m = CHAPTER_FILE.exec(fileName);
  return m ? (m[1] ?? "") : null;
}

/** What a chapter file holds, by its name: "ffmetadata" for the (ff)metadata.txt names, else the .chapters file's extension. */
export function chapterFileKind(fileName: string): ChapterFileKind | null {
  const name = CHAPTER_FILE.exec(fileName)?.[2]?.toLowerCase();
  if (!name) return null;
  if (!name.startsWith("chapters.")) return "ffmetadata";
  return name.slice("chapters.".length) as ChapterFileKind;
}

/** Clock text to seconds: "1:02:30.5", "02:30", "90", "00:00:05,250". Null when it isn't a time. */
export function parseClock(text: string): number | null {
  const m = /^\s*(?:(\d{1,3}):)?(\d{1,3}):(\d{1,2})(?:[.,](\d{1,9}))?\s*$/.exec(text) ?? /^\s*()()(\d{1,6})(?:[.,](\d{1,9}))?\s*$/.exec(text);
  if (!m) return null;
  const [, h, min, s, frac] = m;
  // Two numbers read as minutes:seconds ("02:30"); a leading single number alone is seconds.
  const seconds = Number(h || 0) * 3600 + Number(min || 0) * 60 + Number(s) + (frac ? Number(`0.${frac}`) : 0);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

const cleanTitle = (t: string) => t.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE);

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d{1,6});/g, (_, n) => String.fromCodePoint(Math.min(Number(n), 0x10ffff)))
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, n) => String.fromCodePoint(Math.min(parseInt(n, 16), 0x10ffff)))
    .replace(/&amp;/g, "&");
}

/** Matroska chapter XML: each ChapterAtom's start time and its first ChapterString; hidden chapters are left out. */
export function parseMatroskaXml(text: string): RawChapter[] {
  const out: RawChapter[] = [];
  // The part from one atom's opening tag to the next opening tag holds that atom's own time and name (nested atoms start new parts).
  for (const part of text.slice(0, MAX_CHARS).split(/<ChapterAtom\b/).slice(1)) {
    if (out.length >= MAX_CHAPTERS) break;
    if (/<ChapterFlagHidden>\s*1\s*</.test(part.split(/<ChapterAtom\b/)[0])) continue;
    const start = /<ChapterTimeStart>([^<]*)</.exec(part)?.[1];
    const seconds = start ? parseClock(start.trim()) : null;
    if (seconds === null) continue;
    const name = /<ChapterString>([^<]*)</.exec(part)?.[1] ?? "";
    out.push({ title: cleanTitle(decodeEntities(name)), startSeconds: seconds });
  }
  return out;
}

/** OGM simple chapters (CHAPTER01=time, CHAPTER01NAME=name), or lines of "time title". */
export function parseChapterText(text: string): RawChapter[] {
  const lines = text.slice(0, MAX_CHARS).replace(/^﻿/, "").split(/\r?\n/);
  const ogmTimes = new Map<string, number>();
  const ogmNames = new Map<string, string>();
  const listed: RawChapter[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const ogm = /^CHAPTER(\d{1,4})(NAME)?\s*=\s*(.*)$/i.exec(line);
    if (ogm) {
      if (ogm[2]) ogmNames.set(ogm[1], cleanTitle(ogm[3]));
      else {
        const seconds = parseClock(ogm[3]);
        if (seconds !== null) ogmTimes.set(ogm[1], seconds);
      }
      continue;
    }
    // "00:00 Opening", "[1:02:30] The chase", "0:00 - Intro"
    const item = /^[[(]?(\d{1,3}(?::\d{1,2}){1,2}(?:[.,]\d{1,3})?)[\])]?\s*[-–—:.]?\s*(.*)$/.exec(line);
    if (item) {
      const seconds = parseClock(item[1]);
      if (seconds !== null) listed.push({ title: cleanTitle(item[2]), startSeconds: seconds });
    }
  }
  if (ogmTimes.size > 0) {
    return [...ogmTimes.entries()].slice(0, MAX_CHAPTERS).map(([key, startSeconds]) => ({ title: ogmNames.get(key) ?? "", startSeconds }));
  }
  return listed.slice(0, MAX_CHAPTERS);
}

/** WebVTT: each cue's start is a chapter, and the cue's text (an identifier line before the timing is ignored) is its title. */
export function parseWebVtt(text: string): RawChapter[] {
  const out: RawChapter[] = [];
  const blocks = text.slice(0, MAX_CHARS).replace(/^﻿/, "").split(/\r?\n\s*\r?\n/);
  for (const block of blocks) {
    if (out.length >= MAX_CHAPTERS) break;
    const lines = block.split(/\r?\n/);
    const at = lines.findIndex((l) => l.includes("-->"));
    if (at < 0) continue;
    const seconds = parseClock(lines[at].split("-->")[0]);
    if (seconds === null) continue;
    out.push({ title: cleanTitle(lines.slice(at + 1).join(" ").replace(/<[^>]*>/g, "")), startSeconds: seconds });
  }
  return out;
}

/** True for text that is FFmetadata: it starts with ";FFMETADATA" (a byte-order mark and blank lines aside). */
export const isFfmetadata = (text: string) => /^\uFEFF?\s*;FFMETADATA/i.test(text);

/** An FFmetadata value with its backslash escapes (\=, \;, \#, \\ and an escaped line break) undone. */
const unescapeFfmetadata = (value: string) => value.replace(/\\(\r?\n|.)/g, (_, c: string) => (c.startsWith("\r") || c === "\n" ? " " : c));

/**
 * FFmetadata: each [CHAPTER] section's START (in TIMEBASE units, 1/1000 when it has none) and its title=. Everything outside chapter
 * sections (the file's own tags, [STREAM] sections) is ignored.
 */
export function parseFfmetadata(text: string): RawChapter[] {
  const out: RawChapter[] = [];
  // A value may run onto the next line after a backslash; join those first, then read line by line.
  const lines = text.slice(0, MAX_CHARS).replace(/^\uFEFF/, "").replace(/\\\r?\n/g, "\\ ").split(/\r?\n/);
  let section: { timebase: number; start: number | null; title: string } | null = null;
  const close = () => {
    if (section && section.start !== null && out.length < MAX_CHAPTERS) {
      out.push({ title: cleanTitle(section.title), startSeconds: section.start * section.timebase });
    }
    section = null;
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith(";") || line.startsWith("#")) continue;
    const header = /^\[(\w+)\]$/.exec(line);
    if (header) {
      close();
      if (header[1].toUpperCase() === "CHAPTER") section = { timebase: 1 / 1000, start: null, title: "" };
      continue;
    }
    if (!section) continue;
    const kv = /^([^=]+)=(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1].trim().toUpperCase();
    const value = kv[2];
    const current = section as { timebase: number; start: number | null; title: string };
    if (key === "TIMEBASE") {
      const tb = /^\s*(\d{1,10})\s*\/\s*(\d{1,10})\s*$/.exec(value);
      if (tb && Number(tb[2]) > 0) current.timebase = Number(tb[1]) / Number(tb[2]);
    } else if (key === "START") {
      const start = /^\s*(\d{1,18})\s*$/.exec(value);
      if (start) current.start = Number(start[1]);
    } else if (key === "TITLE") {
      current.title = unescapeFfmetadata(value);
    }
  }
  close();
  return out.filter((c) => Number.isFinite(c.startSeconds) && c.startSeconds >= 0);
}

/** The chapters in a chapter file, picked by its name (and, for a .chapters.txt, by what is in it). An unreadable file gives an empty list. */
export function parseChapterFile(fileName: string, text: string): RawChapter[] {
  const kind = chapterFileKind(fileName);
  try {
    if (kind === "xml") return parseMatroskaXml(text);
    if (kind === "vtt") return parseWebVtt(text);
    if (kind === "ffmetadata") return parseFfmetadata(text);
    if (kind === "txt") return isFfmetadata(text) ? parseFfmetadata(text) : parseChapterText(text);
  } catch {
    // fall through: a file that can't be parsed has no chapters
  }
  return [];
}

/**
 * A .chapters.txt that is only names, one per line, with no times: the names, in order, for the chapters inside the video. Null for
 * any other file, one that has times in it (that one is parsed as chapters), or one with fewer than two names. Blank lines and lines
 * starting with # or ; are skipped.
 */
export function parseChapterNames(fileName: string, text: string): string[] | null {
  if (chapterFileKind(fileName) !== "txt" || isFfmetadata(text)) return null;
  if (parseChapterText(text).length > 0) return null;
  const names = text
    .slice(0, MAX_CHARS)
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#") && !l.startsWith(";"))
    .map(cleanTitle)
    .filter(Boolean)
    .slice(0, MAX_CHAPTERS);
  // One line is a note, not a list of chapters.
  return names.length >= 2 ? names : null;
}

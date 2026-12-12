/**
 * Makes resolution versions of every movie and TV episode, working straight against Box through Roam's own stored Box connection (the
 * same way scripts/remux-box.ts does). For each movie or episode:
 *   1. works out the original's real resolution (from what Roam probed) and names the lower rungs of the ladder to make:
 *      2160p, 1440p, 1080p, 720p, 480p, 360p, 240p, 144p - only those BELOW the original, never an upscale;
 *   2. downloads the original (all of its parts) once and encodes each missing rung as H.264, scaled to the same shape and bitrate-capped
 *      so the file stays under Box's size limit. A film that is in several parts becomes ONE file per version (the original's own parts
 *      are left as they are). Each rung keeps the original's audio ("<name> - 720p.mp4"); when that audio is one browsers can't play
 *      (AC-3, DTS ...) a stereo/multichannel AAC copy goes beside it ("<name> - 720p.aac.mp4"), like the original's own;
 *   3. renames the original to say what it is ("<name> - 1080p.<ext>", each part, and its ".aac" copy with it) - last, so a run that
 *      stops half way is simply finished by running it again.
 * Each new version is added to Roam as soon as it is uploaded (probed, linked to its movie or episode), so no rescan is needed; the
 * original's rename is recorded too. Safe to re-run: files that already exist in Box are skipped. (The original's own ".aac" copy is made by
 * scripts/remux-box.ts; run that too if some originals lack one.)
 *
 * Run from the repo root (reads .env.local; never writes it):
 *
 *   npx tsx --env-file=.env.local scripts/make-versions-box.ts --dry-run
 *   npx tsx --env-file=.env.local scripts/make-versions-box.ts
 *
 * Options:
 *   --dry-run            report what would be made and renamed, change nothing
 *   --only movies|shows
 *   --library <id>       only this library
 *   --title <id>         only this movie/show
 *   --video-codec hev1   only films/episodes whose original is in this video codec (the fourcc Roam recorded, e.g. hev1: HEVC that
 *                        iOS can't play). The lower versions are H.264, which plays everywhere.
 *   --h264-copy          instead of the lower rungs, make ONE H.264 copy at the original's own resolution ("<name> - 720p.mp4") and
 *                        rename the original to "<name> - 720p HEVC.mp4" (use with --video-codec; "MPEG-4" for mp4v). An original
 *                        already named "- 720p" is renamed too, first, so the two never share a label. The lower rungs are left to
 *                        a normal run, which then works from the H.264 copy. Needs the original's height to be a ladder rung.
 *                        E.g. MPEG-4 Part 2 originals, which Chrome, Edge and Firefox show no picture for:
 *                          npx tsx --env-file=.env.local scripts/make-versions-box.ts --video-codec mp4v --h264-copy --dry-run
 *   --skip-file <text>   leave out any part whose file name contains this text (a stray whole-film copy filed as a part); it stays as it is
 *   --rungs 720,480      only these rungs (default: the whole ladder below the original)
 *   --limit <n>          stop after n films/episodes
 *   --skip-rename        make the lower versions but leave the original's name alone
 *   --preset <name>      x264 preset (default medium; slower = smaller files, much slower encodes)
 *   --crf <n>            x264 quality (default 23; lower = better and bigger)
 *   --tmp <dir>          scratch space (needs room for all of one film's parts plus two encodes)
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { episodes, libraries, mediaFiles, seasons, titles } from "@/lib/db/schema";
import { isBrowserSafeAudioCodec } from "@/lib/scan/codec-support";
import { probeMp4VideoSize } from "@/lib/scan/mp4-duration";
import { registerAacCopy, registerVersion } from "@/lib/remux/register-version";
import { splitVersionLabel, stripVariantSuffix, variantFileName, withoutSplitMarker, withVersionLabel } from "@/lib/scan/conventions";
import { createBoxProviderForServer, getFreshDownloadUrl, renameBoxEntry } from "@/lib/storage/box";
import { ensureFreshAccessToken, withBoxClient } from "@/lib/storage/box-token-storage";
import { downloadToFile, runFfmpeg, uploadFile, type TokenProvider } from "@/lib/remux/remux-core.mjs";
import { parseAudioKbps, parseFirstAudioStream, parseVideoInfo } from "@/lib/remux/ffmpeg-probe";
import { ensureFfmpeg } from "@/lib/remux/tier1";
import { audioNeedsAacCopy, buildVersionArgs, MAX_OUTPUT_BYTES, originalLabel, RUNGS, rungLabel, rungsBelow, videoKbps } from "@/lib/remux/version-plan";
import { effectiveHeight } from "@/lib/player/versions";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const skipRename = args.includes("--skip-rename");
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const only = flag("--only");
const libraryFilter = flag("--library");
const titleFilter = flag("--title");
const skipFile = flag("--skip-file")?.toLowerCase();
const h264Copy = args.includes("--h264-copy");
const codecFilter = flag("--video-codec")?.toLowerCase();
const limit = Number(flag("--limit") ?? Infinity);
const preset = flag("--preset") ?? "medium";
const crf = Number(flag("--crf") ?? 23);
const wanted = flag("--rungs")?.split(",").map((n) => Number(n.trim())).filter((n) => Number.isInteger(n));
const workRoot = flag("--tmp") ?? join(tmpdir(), "roam-versions-local");

const FFMPEG_TIMEOUT_MS = 12 * 60 * 60_000;
const UPLOAD_ATTEMPTS = 6;
/** A file this much over the limit after encoding is squeezed again (at most this many times). */
const SQUEEZE_ATTEMPTS = 2;
/** Audio bitrate to assume for the size budget when the original's can't be read (a generous 5.1 DTS-ish figure). */
const GUESS_AUDIO_KBPS = 768;

type Variant = { boxFileId: string; filename: string };
type Part = {
  boxFileId: string;
  filename: string;
  sizeBytes: number | null;
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  audioCodec: string | null;
  videoCodec: string | null;
  codecProbed: boolean;
  variants: Variant[];
};
/** One movie or episode's original, as the ordered parts it plays from (one part for most). */
type Group = {
  serverId: string;
  folderId: string;
  label: string;
  parts: Part[];
  /** The movie or episodes that play this original (several for a combined multi-episode file): new versions are added to each. */
  owners: { kind: "title" | "episode"; id: string }[];
};

async function loadGroups(): Promise<{ groups: Group[]; skipped: string[] }> {
  type Row = {
    ownerKind: "title" | "episode";
    ownerId: string;
    sizeBytes: number | null;
    versionLabel: string;
    partIndex: number;
    id: string;
    boxFileId: string;
    filename: string;
    width: number | null;
    height: number | null;
    durationSeconds: number | null;
    audioCodec: string | null;
    videoCodec: string | null;
    codecProbed: boolean;
    trimDurationSeconds: number | null;
    serverId: string;
    folderId: string;
    label: string;
  };
  const rows: Row[] = [];
  const scope = (libraryId: typeof titles.libraryId, titleId: typeof titles.id) =>
    and(libraryFilter ? eq(libraryId, libraryFilter) : undefined, titleFilter ? eq(titleId, titleFilter) : undefined);
  const columns = {
    sizeBytes: mediaFiles.sizeBytes,
    ownerId: mediaFiles.ownerId,
    versionLabel: mediaFiles.versionLabel,
    partIndex: mediaFiles.partIndex,
    id: mediaFiles.id,
    boxFileId: mediaFiles.boxFileId,
    filename: mediaFiles.filename,
    width: mediaFiles.width,
    height: mediaFiles.height,
    durationSeconds: mediaFiles.durationSeconds,
    audioCodec: mediaFiles.audioCodec,
    videoCodec: mediaFiles.videoCodec,
    codecProbed: mediaFiles.codecProbed,
    trimDurationSeconds: mediaFiles.trimDurationSeconds,
    serverId: libraries.serverId,
  };

  if (only !== "shows") {
    const movies = await db
      .select({ ...columns, folderId: sql<string>`coalesce(${titles.parentFolderId}, ${titles.boxFolderId})` })
      .from(mediaFiles)
      .innerJoin(titles, eq(mediaFiles.ownerId, titles.id))
      .innerJoin(libraries, eq(titles.libraryId, libraries.id))
      .where(and(eq(mediaFiles.ownerKind, "title"), isNull(mediaFiles.variantOfMediaFileId), eq(titles.kind, "movie"), eq(libraries.kind, "movies"), scope(titles.libraryId, titles.id)))
      .orderBy(asc(mediaFiles.partIndex));
    rows.push(...movies.map((m) => ({ ...m, ownerKind: "title" as const, ownerId: m.ownerId as string, label: m.filename })));
  }
  if (only !== "movies") {
    const eps = await db
      .select({ ...columns, episodeFolderId: episodes.boxFolderId, seasonFolderId: seasons.boxFolderId, showName: titles.name })
      .from(mediaFiles)
      .innerJoin(episodes, eq(mediaFiles.ownerId, episodes.id))
      .innerJoin(seasons, eq(episodes.seasonId, seasons.id))
      .innerJoin(titles, eq(seasons.titleId, titles.id))
      .innerJoin(libraries, eq(titles.libraryId, libraries.id))
      .where(and(eq(mediaFiles.ownerKind, "episode"), isNull(mediaFiles.variantOfMediaFileId), eq(libraries.kind, "shows"), scope(titles.libraryId, titles.id)))
      .orderBy(asc(mediaFiles.partIndex));
    rows.push(...eps.map(({ episodeFolderId, seasonFolderId, showName, ...r }) => ({ ...r, ownerKind: "episode" as const, ownerId: r.ownerId as string, folderId: episodeFolderId ?? seasonFolderId, label: `${showName} — ${r.filename}` })));
  }

  // Per movie or episode, the original is its highest-resolution version (a rerun finds the already-renamed original, not a smaller version).
  const byOwner = new Map<string, Row[]>();
  for (const r of rows) byOwner.set(r.ownerId, [...(byOwner.get(r.ownerId) ?? []), r]);
  const skipped: string[] = [];
  const groups = new Map<string, Group>();
  const primaryIdsByBoxFile = new Map<string, string[]>();
  for (const ownerRows of byOwner.values()) {
    const versions = new Map<string, Row[]>();
    for (const r of ownerRows) versions.set(r.versionLabel, [...(versions.get(r.versionLabel) ?? []), r]);
    const height = (rs: Row[]) => {
      const withSize = rs.find((r) => r.width && r.height);
      return withSize ? (effectiveHeight(withSize.width, withSize.height) ?? -1) : -1;
    };
    const best = [...versions.entries()].sort(([la, a], [lb, b]) => height(b) - height(a) || (la === "" ? -1 : lb === "" ? 1 : la.localeCompare(lb)))[0][1];
    const parts = [...best].filter((r) => !skipFile || !r.filename.toLowerCase().includes(skipFile)).sort((a, b) => a.partIndex - b.partIndex);
    if (parts.length === 0) continue;
    if (codecFilter && parts[0].videoCodec?.toLowerCase() !== codecFilter) continue;
    // A piece of a combined multi-episode file that is also split into parts can't be joined into one file for one episode.
    if (parts.some((r) => r.trimDurationSeconds !== null)) {
      skipped.push(`${parts[0].label}: part of a multi-episode file (not handled)`);
      continue;
    }
    const key = `${parts[0].serverId}:${parts.map((r) => r.boxFileId).join(",")}`;
    const existingGroup = groups.get(key);
    if (existingGroup) {
      // a combined multi-episode file is one original for all its episodes
      if (!existingGroup.owners.some((o) => o.id === parts[0].ownerId)) existingGroup.owners.push({ kind: parts[0].ownerKind, id: parts[0].ownerId });
      for (const r of parts) primaryIdsByBoxFile.set(r.boxFileId, [...(primaryIdsByBoxFile.get(r.boxFileId) ?? []), r.id]);
      continue;
    }
    for (const r of parts) primaryIdsByBoxFile.set(r.boxFileId, [...(primaryIdsByBoxFile.get(r.boxFileId) ?? []), r.id]);
    groups.set(key, {
      serverId: parts[0].serverId,
      folderId: parts[0].folderId,
      label: parts.length > 1 ? `${parts[0].label} (+${parts.length - 1} more part${parts.length > 2 ? "s" : ""})` : parts[0].label,
      owners: [{ kind: parts[0].ownerKind, id: parts[0].ownerId }],
      parts: parts.map((r) => ({ boxFileId: r.boxFileId, filename: r.filename, sizeBytes: r.sizeBytes, width: r.width, height: r.height, durationSeconds: r.durationSeconds, audioCodec: r.audioCodec, videoCodec: r.videoCodec, codecProbed: r.codecProbed, variants: [] })),
    });
  }
  const out = [...groups.values()].sort((a, b) => a.parts[0].filename.localeCompare(b.parts[0].filename));
  // Their browser-friendly (".aac") copies, which are renamed along with them.
  const primaryIds = [...primaryIdsByBoxFile.values()].flat();
  const partByPrimaryId = new Map<string, Part>();
  for (const g of out) for (const part of g.parts) for (const id of primaryIdsByBoxFile.get(part.boxFileId) ?? []) partByPrimaryId.set(id, part);
  for (let i = 0; i < primaryIds.length; i += 500) {
    const vs = await db
      .select({ of: mediaFiles.variantOfMediaFileId, boxFileId: mediaFiles.boxFileId, filename: mediaFiles.filename })
      .from(mediaFiles)
      .where(and(isNotNull(mediaFiles.variantOfMediaFileId), inArray(mediaFiles.variantOfMediaFileId, primaryIds.slice(i, i + 500))));
    for (const v of vs) {
      const part = v.of ? partByPrimaryId.get(v.of) : undefined;
      if (part && !part.variants.some((x) => x.boxFileId === v.boxFileId)) part.variants.push({ boxFileId: v.boxFileId, filename: v.filename });
    }
  }
  return { groups: out, skipped };
}

/** A full-access token for the server's connected Box account (this script runs as its owner), refreshed on demand. */
function tokenProvider(serverId: string): TokenProvider {
  return (force) =>
    withBoxClient(serverId, async (client) => {
      if (!force) await ensureFreshAccessToken(client, serverId);
      const token = force ? await client.auth.refreshToken() : await client.auth.retrieveToken();
      if (!token.accessToken) throw new Error("Box returned no access token");
      return token.accessToken;
    });
}

/** ffmpeg's input summary of a LOCAL file (it exits nonzero without an output; that's expected). */
function summarize(ffmpeg: string, file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ["-hide_banner", "-i", file], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", () => resolve(err));
  });
}

/** Runs one encode, printing progress about once a minute. */
function encode(ffmpeg: string, argv: string[], durationSeconds: number | null): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, argv, { stdio: ["ignore", "ignore", "pipe"] });
    let tail = "";
    let lastPrint = Date.now();
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("ffmpeg timed out"));
    }, FFMPEG_TIMEOUT_MS);
    child.stderr.on("data", (d: Buffer) => {
      tail = (tail + d.toString()).slice(-4000);
      if (Date.now() - lastPrint < 60_000) return;
      const t = [...tail.matchAll(/time=(\d+):(\d{2}):(\d{2})/g)].pop();
      if (!t) return;
      lastPrint = Date.now();
      const done = Number(t[1]) * 3600 + Number(t[2]) * 60 + Number(t[3]);
      console.log(`      ${durationSeconds ? `${Math.min(99, Math.round((done / durationSeconds) * 100))}%` : `${Math.round(done / 60)} min in`}`);
    });
    child.on("error", (e) => (clearTimeout(timer), reject(e)));
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited ${code}: ${tail.slice(-600)}`));
    });
  });
}

async function uploadWithRetries(getToken: TokenProvider, folderId: string, name: string, filePath: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await uploadFile({
        getToken,
        folderId,
        name,
        filePath,
        onProgress: ({ part, parts, uploadedBytes, size }) => console.log(`      upload part ${part}/${parts} (${Math.round((uploadedBytes / size) * 100)}%)`),
      });
    } catch (err) {
      if (attempt >= UPLOAD_ATTEMPTS) throw err;
      const waitSeconds = Math.min(30 * attempt, 120);
      console.warn(`      upload attempt ${attempt} failed (${(err as Error).message.split("\n")[0]}); retrying in ${waitSeconds}s`);
      await new Promise((r) => setTimeout(r, waitSeconds * 1000));
    }
  }
}

const folderNames = new Map<string, Set<string>>();
/** The lower-cased file names in a Box folder (kept up to date as this script adds and renames files). */
async function namesIn(serverId: string, folderId: string): Promise<Set<string>> {
  const key = `${serverId}:${folderId}`;
  let names = folderNames.get(key);
  if (!names) {
    const entries = await createBoxProviderForServer(serverId).listFolder(folderId);
    names = new Set(entries.filter((e) => e.kind === "file").map((e) => e.name.toLowerCase()));
    folderNames.set(key, names);
  }
  return names;
}

type Plan = {
  g: Group;
  srcLabel: string;
  /** The film's name with no label and no part marker: what each version's single file is named from. */
  baseName: string;
  missing: number[];
  renames: { part: Part; to: string }[];
  note: string | null;
  /** The original already had the label its copy is to have: it is renamed before the copy is made, not after. */
  renameFirst: boolean;
};

const mainName = (p: Pick<Plan, "baseName">, rung: number) => withVersionLabel(p.baseName, rungLabel(rung));

/** What a film needs, from its name, its probed size and what is already in its Box folder. Null when there is nothing to do. */
async function plan(g: Group): Promise<Plan | { skip: string } | null> {
  const first = g.parts[0];
  let sized = g.parts.find((x) => x.width && x.height);
  if (!sized) {
    // Roam hasn't recorded the picture size yet: read it from the file's header (no download), and record it.
    const fetchRange = (start: number, end: number) => createBoxProviderForServer(g.serverId).fetchByteRange(first.boxFileId, start, end);
    const size = first.sizeBytes ? await probeMp4VideoSize(fetchRange, first.sizeBytes).catch(() => null) : null;
    if (!size) return { skip: "its picture size couldn't be read from the file" };
    first.width = size.width;
    first.height = size.height;
    if (!dryRun) await db.update(mediaFiles).set({ width: size.width, height: size.height }).where(and(eq(mediaFiles.boxFileId, first.boxFileId), isNull(mediaFiles.variantOfMediaFileId)));
    sized = first;
  }
  if (!sized.width || !sized.height) return { skip: "its picture size isn't known" };
  const parsed = splitVersionLabel(first.filename);
  const ownLabel = originalLabel(sized.width, sized.height);
  // Making an H.264 copy at the original's own resolution, the original's version is named for its codec ("720p HEVC", "480p MPEG-4"),
  // also when its name already says "480p": the copy takes that plain label, and the two must never share one (they'd play as parts).
  const relabel = h264Copy && parsed.label === ownLabel.toLowerCase();
  const srcLabel = relabel ? `${ownLabel} ${codecWord()}` : parsed.label || (h264Copy ? `${ownLabel} ${codecWord()}` : ownLabel);
  const baseName = withoutSplitMarker(parsed.rest);
  const names = await namesIn(g.serverId, g.folderId);
  const ownRung = Number.parseInt(ownLabel, 10);
  if (h264Copy && !(RUNGS as readonly number[]).includes(ownRung)) return { skip: `its height (${ownLabel}) isn't a rung of the ladder` };
  // The original's audio, when Roam has read it, says whether each rung also wants an AAC copy; otherwise that is decided at encode time.
  const wantsAac = first.codecProbed && !isBrowserSafeAudioCodec(first.audioCodec);
  const missing = (h264Copy ? [ownRung] : rungsBelow(sized.width, sized.height, wanted)).filter((r) => {
    const main = withVersionLabel(baseName, rungLabel(r)).toLowerCase();
    return !names.has(main) || (wantsAac && !names.has(variantFileName(main).toLowerCase()));
  });
  const renames: Plan["renames"] = [];
  const notes: string[] = [];
  if ((!parsed.label || relabel) && !skipRename) {
    for (const part of g.parts) {
      const to = relabel ? replaceVersionLabel(part.filename, srcLabel) : withVersionLabel(part.filename, srcLabel);
      if (names.has(to.toLowerCase())) notes.push(`can't rename "${part.filename}" to "${to}": that name is already there`);
      else renames.push({ part, to });
    }
  }
  const note = notes.length ? notes.join("; ") : null;
  if (missing.length === 0 && renames.length === 0) return note ? { skip: note } : null;
  return { g, srcLabel, baseName, missing, renames, note, renameFirst: relabel };
}

/** The word for the original's video codec in its new version label. */
function codecWord(): string {
  const c = codecFilter ?? "";
  if (c === "hev1" || c === "hvc1") return "HEVC";
  if (c === "mp4v") return "MPEG-4";
  return c.toUpperCase() || "HEVC";
}

/** A file name with its resolution label (the last, as splitVersionLabel reads it) swapped for another; one without gets it added. */
function replaceVersionLabel(fileName: string, label: string): string {
  const current = splitVersionLabel(fileName).label;
  if (!current) return withVersionLabel(fileName, label);
  const dot = fileName.lastIndexOf(".");
  const ext = dot > 0 ? fileName.slice(dot) : "";
  const parts = (dot > 0 ? fileName.slice(0, dot) : fileName).split(/(\s+-\s+)/);
  for (let i = parts.length - 1; i >= 2; i -= 2) {
    if (parts[i].trim().toLowerCase().replace(/\s+/g, " ") === current) {
      parts[i] = label;
      return parts.join("") + ext;
    }
  }
  return fileName;
}

async function makeRungs(ffmpeg: string, p: Plan) {
  const { g } = p;
  const dir = join(workRoot, randomUUID());
  await mkdir(dir, { recursive: true });
  try {
    // All of the original's parts, then one input that plays them as one film.
    const inputs: string[] = [];
    for (const [i, part] of g.parts.entries()) {
      const file = join(dir, `part-${i + 1}.mp4`);
      const { url } = await getFreshDownloadUrl(g.serverId, part.boxFileId);
      console.log(`   downloading${g.parts.length > 1 ? ` part ${i + 1}/${g.parts.length}` : ""} ...`);
      await downloadToFile(url, file);
      inputs.push(file);
    }
    let duration = 0;
    let info: ReturnType<typeof parseVideoInfo> = null;
    let audio: ReturnType<typeof parseFirstAudioStream> = null;
    let sourceAudioKbps: number | null = null;
    for (const [i, file] of inputs.entries()) {
      const summary = await summarize(ffmpeg, file);
      const here = parseVideoInfo(summary);
      if (!here) throw new Error(`no video stream found in part ${i + 1}`);
      duration += here.durationSeconds ?? g.parts[i].durationSeconds ?? 0;
      if (i === 0) {
        info = here;
        audio = parseFirstAudioStream(summary);
        sourceAudioKbps = parseAudioKbps(summary);
      }
    }
    if (!info) throw new Error("no video stream found");
    const inputArgs = inputs.length === 1 ? ["-i", inputs[0]] : ["-f", "concat", "-safe", "0", "-i", join(dir, "parts.txt")];
    if (inputs.length > 1) await writeFile(join(dir, "parts.txt"), inputs.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n") + "\n");
    const wantsAac = audio !== null && audioNeedsAacCopy(audio.codec);
    const getToken = tokenProvider(g.serverId);
    const names = await namesIn(g.serverId, g.folderId);

    for (const rung of p.missing) {
      const name = mainName(p, rung);
      const aacName = variantFileName(name);
      const output = join(dir, `out-${rung}.mp4`);
      const label = rungLabel(rung);

      let mainRows: string[] = [];
      // The rung with the original's audio kept as it is; if the container won't take that audio, it gets AAC and needs no copy.
      // MP3 inside an MP4 plays in some browsers and is silent in others (iOS), so it is always re-encoded to AAC.
      let audioMode: "copy" | "aac" = audio?.codec?.toLowerCase() === "mp3" ? "aac" : "copy";
      let kbps = videoKbps(rung, duration, MAX_OUTPUT_BYTES, audioMode === "copy" ? (sourceAudioKbps ?? GUESS_AUDIO_KBPS) : undefined);
      console.log(`   [${label}] encoding (${kbps} kbit/s ceiling${g.parts.length > 1 ? `, ${g.parts.length} parts joined` : ""}) ...`);
      const started = Date.now();
      for (let squeeze = 0; ; squeeze++) {
        try {
          await encode(ffmpeg, buildVersionArgs(inputArgs, output, { width: info.width, height: info.height, rung, kbps, preset, crf, audioMode }), duration);
        } catch (err) {
          if (audioMode === "aac") throw err;
          console.warn(`   [${label}] couldn't keep the original audio (${(err as Error).message.split("\n")[0].slice(0, 120)}); using AAC`);
          audioMode = "aac";
          kbps = videoKbps(rung, duration);
          continue;
        }
        const size = (await stat(output)).size;
        if (size <= MAX_OUTPUT_BYTES) break;
        if (squeeze >= SQUEEZE_ATTEMPTS) throw new Error(`the ${label} encode is ${Math.round(size / 1024 ** 2)} MB, over Box's limit, even squeezed`);
        kbps = Math.max(100, Math.floor((kbps * MAX_OUTPUT_BYTES * 0.9) / size));
        console.log(`   [${label}] too big (${Math.round(size / 1024 ** 2)} MB); encoding again at ${kbps} kbit/s ...`);
      }
      console.log(`   [${label}] encoded in ${Math.round((Date.now() - started) / 1000)}s`);

      if (!names.has(name.toLowerCase())) {
        console.log(`   [${label}] uploading "${name}" ...`);
        const uploaded = await uploadWithRetries(getToken, g.folderId, name, output);
        if ("conflictId" in uploaded) console.warn(`   [${label}] "${name}" is already in Box; left alone`);
        else mainRows = await registerVersion(createBoxProviderForServer(g.serverId), g.owners, name, uploaded);
        names.add(name.toLowerCase());
        if (mainRows.length) console.log(`   [${label}] added to Roam`);
      }

      // The AAC copy beside it: the same picture, the audio made browser-friendly (like the original's own ".aac" copy).
      if (wantsAac && audioMode === "copy" && !names.has(aacName.toLowerCase())) {
        const aacOut = join(dir, `out-${rung}.aac.mp4`);
        const channels = Math.min(audio?.channels ?? 2, 8);
        try {
          await runFfmpeg(ffmpeg, output, aacOut, { timeoutMs: FFMPEG_TIMEOUT_MS, channels });
        } catch (err) {
          if (channels <= 2) throw err;
          console.warn(`   [${label}] ${channels}-channel AAC failed; retrying as stereo`);
          await runFfmpeg(ffmpeg, output, aacOut, { timeoutMs: FFMPEG_TIMEOUT_MS });
        }
        if ((await stat(aacOut)).size > MAX_OUTPUT_BYTES) {
          console.warn(`   [${label}] its AAC copy would be over Box's limit; not uploaded`);
        } else {
          console.log(`   [${label}] uploading "${aacName}" ...`);
          const uploaded = await uploadWithRetries(getToken, g.folderId, aacName, aacOut);
          if ("conflictId" in uploaded) console.warn(`   [${label}] "${aacName}" is already in Box; left alone`);
          else await registerAacCopy(createBoxProviderForServer(g.serverId), mainRows, aacName, uploaded);
          names.add(aacName.toLowerCase());
        }
        await rm(aacOut, { force: true });
      }
      await rm(output, { force: true });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Renames the original (each part, and its ".aac" copies) to say what resolution it is, in Box and in Roam's records. */
async function renameOriginal(p: Plan) {
  const { g } = p;
  const names = await namesIn(g.serverId, g.folderId);
  for (const { part, to } of p.renames) {
    await renameBoxEntry(g.serverId, "file", part.boxFileId, to);
    names.delete(part.filename.toLowerCase());
    names.add(to.toLowerCase());
    await db.update(mediaFiles).set({ filename: to, versionLabel: p.srcLabel.toLowerCase() }).where(and(eq(mediaFiles.boxFileId, part.boxFileId), isNull(mediaFiles.variantOfMediaFileId)));
    for (const v of part.variants) {
      // A relabelled original's copy is named after the original's new name ("<name> - 480p MPEG-4 - pt1.aac.mp4").
      const copyTo = p.renameFirst ? variantFileName(to) : variantFileName(withVersionLabel(stripVariantSuffix(v.filename), p.srcLabel));
      if (copyTo === v.filename) continue;
      if (names.has(copyTo.toLowerCase())) {
        console.warn(`   its browser-friendly copy can't be renamed to "${copyTo}": that name is taken`);
        continue;
      }
      await renameBoxEntry(g.serverId, "file", v.boxFileId, copyTo);
      names.delete(v.filename.toLowerCase());
      names.add(copyTo.toLowerCase());
      await db.update(mediaFiles).set({ filename: copyTo }).where(and(eq(mediaFiles.boxFileId, v.boxFileId), isNotNull(mediaFiles.variantOfMediaFileId)));
    }
  }
}

async function main() {
  if (only && only !== "movies" && only !== "shows") throw new Error('--only must be "movies" or "shows"');
  if (!Number.isFinite(crf) || crf < 10 || crf > 40) throw new Error("--crf must be a number from 10 to 40");
  if (wanted && wanted.length === 0) throw new Error('--rungs needs numbers like "720,480"');
  const ffmpeg = await ensureFfmpeg();
  const { groups, skipped: unhandled } = await loadGroups();
  console.log(`${dryRun ? "Dry run: " : ""}${groups.length} movie(s) and episode(s) in Roam to check`);
  for (const u of unhandled) console.warn(`[skipped] ${u}`);

  const c = { done: 0, rungs: 0, renamed: 0, nothing: 0, skipped: unhandled.length, failed: 0 };
  let handled = 0;
  for (const g of groups) {
    if (handled >= limit) break;
    let p: Awaited<ReturnType<typeof plan>>;
    try {
      p = await plan(g);
    } catch (err) {
      c.failed++;
      console.error(`[failed] ${g.label}: ${(err as Error).message}`);
      continue;
    }
    if (p === null) {
      c.nothing++;
      continue;
    }
    if ("skip" in p) {
      c.skipped++;
      console.warn(`[skipped] ${g.label}: ${p.skip}`);
      continue;
    }
    const what = [p.missing.length ? `make ${p.missing.map(rungLabel).join(", ")}` : null, p.renames.length ? `rename ${p.renames.length > 1 ? `${p.renames.length} parts` : `to "${p.renames[0].to}"`}` : null].filter(Boolean).join(" and ");
    if (p.note) console.warn(`[note] ${g.label}: ${p.note}`);
    if (dryRun) {
      console.log(`[would] ${g.label} (${p.srcLabel}): ${what}`);
      c.rungs += p.missing.length;
      c.renamed += p.renames.length;
      handled++;
      continue;
    }
    try {
      console.log(`[work] ${g.label} (${p.srcLabel}): ${what}`);
      const started = Date.now();
      // A relabelled original is renamed first, so its new copy never shares its label, even for a moment (a rerun then finds the
      // renamed original and still makes the copy).
      if (p.renameFirst) await renameOriginal(p);
      if (p.missing.length) await makeRungs(ffmpeg, p);
      if (!p.renameFirst) await renameOriginal(p);
      c.rungs += p.missing.length;
      c.renamed += p.renames.length;
      c.done++;
      handled++;
      console.log(`[done] ${g.label} (${Math.round((Date.now() - started) / 1000)}s)`);
    } catch (err) {
      c.failed++;
      const cause = (err as { cause?: { code?: string; message?: string } }).cause;
      console.error(`[failed] ${g.label}: ${(err as Error).message}${cause ? ` (${cause.code ?? ""} ${cause.message ?? ""})` : ""}`);
    }
  }
  console.log(
    `\n${dryRun ? "Would make" : "Made"} ${c.rungs} lower version(s) and ${dryRun ? "rename" : "renamed"} ${c.renamed} original file(s); ` +
      `${c.nothing} already complete, ${c.skipped} skipped, ${c.failed} failed.` +
      (dryRun || (c.rungs === 0 && c.renamed === 0) ? "" : "\nThe new versions were added to Roam as they were uploaded; if any \"a rescan will pick it up\" warnings appeared above, rescan that library.")
  );
  if (c.failed) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => process.exit());

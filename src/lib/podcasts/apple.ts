/**
 * Finding a podcast in the Apple Podcasts directory (the public iTunes Search API: no key, only the podcast's name is sent). A match gives
 * its author, its picture, its website and, above all, its feed, from which its description and its episodes' dates and descriptions are
 * read. Matching is careful: every word of the folder's name must be in the directory's name, with few words more.
 */
import { htmlToText, type FeedEpisode } from "./feed";

export interface AppleResult {
  appleId: number;
  name: string;
  author: string | null;
  feedUrl: string | null;
  artworkUrl: string | null;
  websiteUrl: string | null;
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const SEARCH = "https://itunes.apple.com/search";
const TIMEOUT_MS = 10_000;
/** A directory name may carry this many words more than the folder's ("Dan Carlin's Hardcore History" for "Hardcore History"). */
const MAX_EXTRA_WORDS = 4;

/** Words to compare names by: lower case, "&" as "and", no punctuation or leading "the", and "podcast" left out. */
export function nameWords(name: string): string[] {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/['’]s\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter((w, i) => w && w !== "podcast" && !(i === 0 && w === "the"));
}

/** How well a directory name fits a folder's: 2 the same words, 1 all the folder's words and a few more, 0 not it. */
export function nameFit(folderName: string, candidate: string): number {
  const want = nameWords(folderName);
  const have = nameWords(candidate);
  if (want.length === 0) return 0;
  if (want.join(" ") === have.join(" ")) return 2;
  const set = new Set(have);
  return want.every((w) => set.has(w)) && have.length - want.length <= MAX_EXTRA_WORDS ? 1 : 0;
}

/** The directory's best fit for a name (the same words beats more words; the directory's own order breaks ties), or null. */
export function pickMatch(folderName: string, results: AppleResult[]): AppleResult | null {
  let best: AppleResult | null = null;
  let bestFit = 0;
  for (const r of results) {
    const fit = nameFit(folderName, r.name);
    if (fit > bestFit) {
      best = r;
      bestFit = fit;
    }
  }
  return best;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const httpUrl = (v: unknown) => {
  const s = str(v);
  return s && /^https:\/\//i.test(s) ? s : s && /^http:\/\//i.test(s) ? s : null;
};

/** Searches the directory for a podcast by name. Throws on a network failure or a bad answer (the caller counts it as a try). */
export async function searchApplePodcasts(name: string, fetchImpl: Fetch = fetch): Promise<AppleResult[]> {
  const url = `${SEARCH}?${new URLSearchParams({ media: "podcast", entity: "podcast", limit: "10", term: name.slice(0, 200) })}`;
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`Apple Podcasts search: HTTP ${res.status}`);
  const body = (await res.json()) as { results?: unknown[] };
  return (Array.isArray(body.results) ? body.results : []).flatMap((r) => {
    const o = r as Record<string, unknown>;
    const appleId = typeof o.collectionId === "number" ? o.collectionId : typeof o.trackId === "number" ? o.trackId : null;
    const name = str(o.collectionName) ?? str(o.trackName);
    if (appleId === null || !name) return [];
    return [{ appleId, name, author: str(o.artistName), feedUrl: httpUrl(o.feedUrl), artworkUrl: httpUrl(o.artworkUrl600) ?? httpUrl(o.artworkUrl100), websiteUrl: httpUrl(o.collectionViewUrl) }];
  });
}

const LOOKUP = "https://itunes.apple.com/lookup";

/**
 * A podcast's episodes as the Apple Podcasts directory lists them (up to its 200 newest), for their dates: Apple keeps some episodes a
 * feed has since dropped. Shaped like a feed's items. Throws on a network failure or a bad answer.
 */
export async function appleEpisodes(appleId: number, fetchImpl: Fetch = fetch): Promise<FeedEpisode[]> {
  const url = `${LOOKUP}?${new URLSearchParams({ id: String(appleId), media: "podcast", entity: "podcastEpisode", limit: "200" })}`;
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`Apple Podcasts episodes: HTTP ${res.status}`);
  const body = (await res.json()) as { results?: unknown[] };
  return (Array.isArray(body.results) ? body.results : []).flatMap((r) => {
    const o = r as Record<string, unknown>;
    if (o.wrapperType !== "podcastEpisode" && o.kind !== "podcast-episode") return [];
    const title = str(o.trackName);
    if (!title) return [];
    const at = str(o.releaseDate) ? new Date(o.releaseDate as string) : null;
    const audioUrl = httpUrl(o.episodeUrl);
    return [
      {
        guid: str(o.episodeGuid) ?? audioUrl ?? `apple:${String(o.trackId ?? title)}`,
        title,
        description: htmlToText(str(o.description)),
        publishedAt: at && !Number.isNaN(at.getTime()) ? at : null,
        audioUrl,
        audioType: null,
        sizeBytes: null,
        durationSeconds: typeof o.trackTimeMillis === "number" && o.trackTimeMillis > 0 ? Math.round(o.trackTimeMillis / 1000) : null,
        imageUrl: httpUrl(o.artworkUrl600),
      },
    ];
  });
}

/** A feed's items, then Apple's for episodes the feed no longer lists (the same title or audio file is the same episode). */
export function withAppleEpisodes(feedItems: readonly FeedEpisode[], apple: readonly FeedEpisode[]): FeedEpisode[] {
  const titles = new Set(feedItems.map((i) => nameWords(i.title).join(" ")));
  const audio = new Set(feedItems.map((i) => i.audioUrl).filter(Boolean));
  return [...feedItems, ...apple.filter((i) => !titles.has(nameWords(i.title).join(" ")) && !(i.audioUrl && audio.has(i.audioUrl)))];
}

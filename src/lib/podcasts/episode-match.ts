/**
 * Which feed item each episode file is, so the feed can date and describe it. Pure. An item is matched by, in turn: the same title;
 * the same audio file name ("dchha62.mp3" in the item's address and in the storage); or its title ending the episode's name (a file named
 * "2024-03-05 - Supernova in the East.mp3"). Each item goes to at most one episode.
 */
import { nameWords } from "./apple";
import type { FeedEpisode } from "./feed";

const norm = (s: string) => nameWords(s).join(" ");
const stemOf = (name: string) => name.replace(/\.[a-z0-9]{2,5}$/i, "");
const fileOfUrl = (url: string | null) => {
  if (!url) return null;
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "") || null;
  } catch {
    return null;
  }
};
/** A title this short is too common to find inside another name. */
const MIN_TAIL_CHARS = 10;

export function matchFeedItems<E extends { id: string; name: string; fileName: string | null }>(episodes: readonly E[], items: readonly FeedEpisode[]): Map<string, FeedEpisode> {
  const out = new Map<string, FeedEpisode>();
  const used = new Set<FeedEpisode>();
  const byTitle = new Map<string, FeedEpisode>();
  const byFile = new Map<string, FeedEpisode>();
  for (const item of items) {
    const t = norm(item.title);
    if (t && !byTitle.has(t)) byTitle.set(t, item);
    const f = fileOfUrl(item.audioUrl);
    if (f) {
      const k = norm(stemOf(f));
      if (k && !byFile.has(k)) byFile.set(k, item);
    }
  }
  const take = (episodeId: string, item: FeedEpisode | undefined) => {
    if (!item || used.has(item) || out.has(episodeId)) return;
    out.set(episodeId, item);
    used.add(item);
  };
  for (const e of episodes) take(e.id, byTitle.get(norm(e.name)));
  for (const e of episodes) if (e.fileName) take(e.id, byFile.get(norm(stemOf(e.fileName))));
  for (const e of episodes) {
    if (out.has(e.id)) continue;
    const name = norm(e.name);
    const hit = items.find((i) => !used.has(i) && norm(i.title).length >= MIN_TAIL_CHARS && name.endsWith(norm(i.title)));
    take(e.id, hit);
  }
  return out;
}

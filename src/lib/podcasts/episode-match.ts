/**
 * Which feed item each episode file is, so the feed can date and describe it. Pure. An episode is found by, in turn: its name (from its file's
 * name) being an item's title, or ending with one ("2024-03-05 - Supernova in the East"); then the same for the title in its file's tags; then
 * its audio file being the item's ("dchha62.mp3" in the item's address and in the storage). Each item goes to at most one episode. `via`
 * says which: an episode found by its own name keeps it; one found another way is called by the item's title.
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

export type FeedMatchVia = "name" | "tag" | "file";
export interface FeedMatch {
  item: FeedEpisode;
  via: FeedMatchVia;
}

export function matchFeedItems<E extends { id: string; name: string; tagTitle?: string | null; fileName: string | null }>(
  episodes: readonly E[],
  items: readonly FeedEpisode[]
): Map<string, FeedMatch> {
  const out = new Map<string, FeedMatch>();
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
  const take = (episodeId: string, item: FeedEpisode | undefined, via: FeedMatchVia) => {
    if (!item || used.has(item) || out.has(episodeId)) return;
    out.set(episodeId, { item, via });
    used.add(item);
  };
  const byName = (via: "name" | "tag") => {
    for (const e of episodes) {
      const t = via === "name" ? e.name : e.tagTitle;
      if (t) take(e.id, byTitle.get(norm(t)), via);
    }
    for (const e of episodes) {
      const t = via === "name" ? e.name : e.tagTitle;
      if (!t || out.has(e.id)) continue;
      const name = norm(t);
      take(e.id, items.find((i) => !used.has(i) && norm(i.title).length >= MIN_TAIL_CHARS && name.endsWith(norm(i.title))), via);
    }
  };
  byName("name");
  byName("tag");
  for (const e of episodes) if (e.fileName) take(e.id, byFile.get(norm(stemOf(e.fileName))), "file");
  return out;
}

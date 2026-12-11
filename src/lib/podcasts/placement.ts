/**
 * Which podcast an episode file belongs to. Pure.
 *
 * A podcast library holds a folder per podcast ("Hardcore History/Episode 1.mp3"); folders inside one are still that podcast's
 * ("Hardcore History/2023/…"). A file loose in the library's top folder belongs to the podcast its tags name (the album, which podcast
 * apps set to the show), else to "Other episodes".
 */
import { artistSortKey, nameKey } from "@/lib/music/placement";

export const LOOSE_EPISODES_NAME = "Other episodes";

export interface PodcastPlace {
  /** podcasts.source_key: the podcast folder's path in the library, or "album:<name>" / "loose" for files in the top folder. */
  key: string;
  name: string;
  sortKey: string;
}

const tidy = (name: string) => name.replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();

export function placeEpisode(folderPath: string | null, albumTag: string | null): PodcastPlace {
  const top = (folderPath ?? "").split("/")[0] ?? "";
  if (top !== "") {
    const name = tidy(top) || top;
    return { key: top, name, sortKey: artistSortKey(name) };
  }
  const album = albumTag ? tidy(albumTag) : "";
  if (album) return { key: `album:${nameKey(album)}`, name: album, sortKey: artistSortKey(album) };
  return { key: "loose", name: LOOSE_EPISODES_NAME, sortKey: "￿" }; // listed last
}

const LEADING_DATE_RE = /^\s*(?:(?:19|20)\d{2}[-. _](?:\d{2})[-. _](?:\d{2})|(?:\d{2})[-. _](?:\d{2})[-. _](?:19|20)\d{2})(?!\d)[\s._–—-]*/;

/**
 * An episode's name from its file's name: the extension and a leading release date ("2024-03-05 - ", "05.03.2024 ") dropped, the date
 * having already dated it. An episode number stays ("43 - Wrath of the Khans I"): a podcast's numbers are part of its episodes' names.
 */
export function episodeNameFromFile(fileName: string): string {
  const base = fileName.replace(/\.[A-Za-z0-9]{1,5}$/, "");
  const name = base.replace(LEADING_DATE_RE, "").trim();
  return name || base.trim() || fileName;
}

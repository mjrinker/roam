/**
 * Playlists kept on this device for offline: the playlist's name and order, its items playing from their own downloads. Each profile keeps
 * its own, like its downloads. The browser-only parts load lazily; `playlistAvailability` and `listenRun` are pure.
 */
import { deleteOfflinePlaylist, listOfflinePlaylists, putOfflinePlaylist } from "./db";
import { removeDownload } from "./manager";
import { offlineStorageSupported } from "./storage";
import { offlinePlaylistKey, type DownloadRecord, type OfflinePlaylist, type OfflinePlaylistItem } from "./types";
import { currentOfflineViewer } from "./viewer";

const all = new Map<string, OfflinePlaylist>();
const listeners = new Set<() => void>();
let snapshot: OfflinePlaylist[] = [];
let loaded: Promise<void> | null = null;

function publish() {
  const viewer = currentOfflineViewer();
  snapshot = [...all.values()].filter((p) => p.viewerId === viewer).sort((a, b) => a.name.localeCompare(b.name));
  for (const l of listeners) l();
}

/** The signed-in profile changed: the list shows that profile's playlists. */
export function notifyPlaylistsViewerChanged() {
  publish();
}

export function subscribeOfflinePlaylists(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export const offlinePlaylistsSnapshot = () => snapshot;

/** Loads the kept playlists. Safe to call many times. */
export function initOfflinePlaylists(): Promise<void> {
  loaded ??= (async () => {
    if (!offlineStorageSupported()) return;
    for (const p of await listOfflinePlaylists().catch(() => [])) all.set(p.key, p);
    publish();
  })();
  return loaded;
}

/** Keeps (or brings up to date) a playlist for the current profile. Does nothing when no profile is known on this device. */
export async function keepPlaylistOffline(p: { playlistId: string; serverId: string; name: string; items: OfflinePlaylistItem[] }): Promise<void> {
  await initOfflinePlaylists();
  const viewerId = currentOfflineViewer();
  if (!viewerId) return;
  const record: OfflinePlaylist = { ...p, key: offlinePlaylistKey(viewerId, p.playlistId), viewerId, savedAt: Date.now() };
  all.set(record.key, record);
  publish();
  await putOfflinePlaylist(record).catch(() => undefined);
}

/** The current profile's kept copy of a playlist, if any. */
export function offlinePlaylistFor(playlistId: string): OfflinePlaylist | null {
  const viewerId = currentOfflineViewer();
  return viewerId ? (all.get(offlinePlaylistKey(viewerId, playlistId)) ?? null) : null;
}

/**
 * Stops keeping a playlist. With `downloads`, its items' downloads go too, except those another kept playlist still has (removing one
 * playlist never empties another).
 */
export async function forgetOfflinePlaylist(key: string, downloads: DownloadRecord[] | null): Promise<void> {
  const p = all.get(key);
  all.delete(key);
  publish();
  await deleteOfflinePlaylist(key).catch(() => undefined);
  if (!p || !downloads) return;
  const stillWanted = new Set(snapshot.flatMap((o) => o.items.map(itemKey)));
  const mine = new Set(p.items.map(itemKey));
  for (const r of downloads) {
    const k = itemKey(r);
    if (mine.has(k) && !stillWanted.has(k)) await removeDownload(r.id);
  }
}

const itemKey = (i: Pick<OfflinePlaylistItem, "kind" | "ownerKind" | "ownerId">) => `${i.kind}:${i.ownerKind}:${i.ownerId}`;

/** For each item of a kept playlist, its finished download on this device (null: not downloaded, or not finished yet). */
export function playlistAvailability(items: readonly OfflinePlaylistItem[], downloads: readonly DownloadRecord[]): (DownloadRecord | null)[] {
  const done = new Map<string, DownloadRecord>();
  for (const r of downloads) if (r.status === "complete" && !done.has(itemKey(r))) done.set(itemKey(r), r);
  return items.map((i) => done.get(itemKey(i)) ?? null);
}

/**
 * What plays on from item `start`: it and the downloaded songs and audiobooks after it, up to the first video (a video plays in its own
 * player) or the end. Items not on the device are passed over.
 */
export function listenRun(items: readonly OfflinePlaylistItem[], available: readonly (DownloadRecord | null)[], start: number): string[] {
  const ids: string[] = [];
  for (let i = start; i < items.length; i++) {
    if (!available[i]) continue;
    if (items[i].kind !== "listen") break;
    ids.push(items[i].ownerId);
  }
  return ids;
}

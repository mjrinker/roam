"use client";

import { useEffect, useSyncExternalStore } from "react";
import { getSnapshot, initDownloads, subscribe } from "./manager";
import { initOfflinePlaylists, offlinePlaylistsSnapshot, subscribeOfflinePlaylists } from "./playlists";
import type { DownloadRecord, OfflinePlaylist } from "./types";

const empty: DownloadRecord[] = [];

/** The downloads on this device, kept current while they run. Empty on the server and until they have loaded. */
export function useDownloads(): DownloadRecord[] {
  useEffect(() => {
    void initDownloads();
  }, []);
  return useSyncExternalStore(subscribe, getSnapshot, () => empty);
}

/** The playlists this profile keeps on this device, by name. */
export function useOfflinePlaylists(): OfflinePlaylist[] {
  useEffect(() => {
    void initOfflinePlaylists();
  }, []);
  return useSyncExternalStore(subscribeOfflinePlaylists, offlinePlaylistsSnapshot, () => emptyPlaylists);
}
const emptyPlaylists: OfflinePlaylist[] = [];

"use client";

import { useState, useSyncExternalStore } from "react";
import { CloudDownload, CloudOff, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { BulkDownloadDialog, loadBulk, type BulkLoaded } from "@/components/library/bulk-actions";
import { playlistApi, type ItemRow } from "@/components/playlists/playlist-api";
import { forgetOfflinePlaylist, keepPlaylistOffline } from "@/lib/offline/playlists";
import { offlineStorageSupported } from "@/lib/offline/storage";
import { offlinePlaylistKey } from "@/lib/offline/types";
import { useDownloads, useOfflinePlaylists } from "@/lib/offline/use-downloads";
import { currentOfflineViewer } from "@/lib/offline/viewer";

/** What of a playlist item can be downloaded: an episode, or a movie, show (its episodes) or audiobook/song. Pictures and eBooks can't. */
export function downloadOwner(item: Pick<ItemRow, "episodeId" | "titleId" | "titleKind">): { kind: "title" | "episode"; id: string } | null {
  if (item.episodeId) return { kind: "episode", id: item.episodeId };
  if (item.titleId && (item.titleKind === "movie" || item.titleKind === "show" || item.titleKind === "audiobook")) return { kind: "title", id: item.titleId };
  return null;
}

/** Every item of a playlist, in order (the server hands them out a page at a time). */
async function allItems(playlistId: string): Promise<ItemRow[]> {
  const out: ItemRow[] = [];
  let after: string | null = null;
  for (let page = 0; page < 100; page++) {
    const res = await playlistApi.items(playlistId, after);
    if (!res.ok) throw new Error(res.error);
    out.push(...res.data.items);
    after = res.data.nextCursor;
    if (!after) break;
  }
  return out;
}

async function loadPlaylist(playlistId: string): Promise<BulkLoaded> {
  const owners = (await allItems(playlistId)).map(downloadOwner).filter((o): o is NonNullable<typeof o> => o !== null);
  const bodies: object[] = [];
  for (let i = 0; i < owners.length; i += 300) bodies.push({ owners: owners.slice(i, i + 300) });
  if (bodies.length === 0) return { items: [], skipped: 0, truncated: false };
  return loadBulk(bodies);
}

/**
 * "Download playlist": saves every item that can be downloaded (a show as its episodes), and keeps the playlist itself on this device so
 * it opens and plays in order without a connection (under Downloads, and on the offline page). Pressed again, it brings the kept copy up
 * to date and downloads what was added since.
 */
export function DownloadPlaylistButton({ serverId, playlistId, name }: { serverId: string; playlistId: string; name: string }) {
  const supported = useSyncExternalStore(() => () => undefined, offlineStorageSupported, () => false);
  const kept = useOfflinePlaylists();
  const downloads = useDownloads();
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  if (!supported) return null;
  const viewerId = currentOfflineViewer();
  const mine = viewerId ? kept.find((p) => p.key === offlinePlaylistKey(viewerId, playlistId)) : undefined;

  async function keep(loaded: BulkLoaded) {
    await keepPlaylistOffline({
      playlistId,
      serverId,
      name,
      items: loaded.items.map((i) => ({ kind: i.kind, ownerKind: i.ownerKind, ownerId: i.ownerId, title: i.title, subtitle: i.subtitle })),
    });
  }

  async function remove() {
    if (!mine) return;
    const alsoFiles = window.confirm(`Stop keeping "${name}" on this device. Also remove its downloads? (Ones another kept playlist has stay.)\n\nOK removes them; Cancel keeps them.`);
    setRemoving(true);
    await forgetOfflinePlaylist(mine.key, alsoFiles ? downloads : null);
    setRemoving(false);
    toast.success(alsoFiles ? "Removed from this device." : "No longer kept offline; its downloads stay.");
  }

  return (
    <>
      <Button type="button" variant="secondary" onClick={() => setOpen(true)} className="h-10 gap-2 rounded-xl">
        <CloudDownload className="size-4" /> {mine ? "Update download" : "Download playlist"}
      </Button>
      {mine && (
        <Button type="button" variant="ghost" onClick={() => void remove()} disabled={removing} className="h-10 gap-2 rounded-xl text-muted-foreground">
          {removing ? <Loader2 className="size-4 animate-spin" /> : <CloudOff className="size-4" />} Remove from device
        </Button>
      )}
      {open && (
        <BulkDownloadDialog
          serverId={serverId}
          load={() => loadPlaylist(playlistId)}
          heading={`Download "${name}"`}
          description="Saved on this device with the playlist's order, to play without a connection (under Downloads)."
          onStarted={keep}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

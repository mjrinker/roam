"use client";

import { useState } from "react";
import { ChevronRight, Film, Headphones, ListMusic, Play } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useAudioActions } from "@/components/audio/audio-player-provider";
import { percentOf } from "@/lib/offline/format";
import { savedBytes } from "@/lib/offline/manager";
import { listenRun, playlistAvailability } from "@/lib/offline/playlists";
import type { DownloadRecord, OfflinePlaylist } from "@/lib/offline/types";
import { useOfflinePlaylists } from "@/lib/offline/use-downloads";

/**
 * The playlists kept on this device, each opening to its items in the playlist's order. Playing an item carries on through the songs and
 * audiobooks after it (up to the next video, which opens in the video player); items not on the device are passed over.
 */
export function OfflinePlaylists({ downloads, onPlayVideo }: { downloads: DownloadRecord[]; onPlayVideo: (record: DownloadRecord) => void }) {
  const playlists = useOfflinePlaylists();
  if (playlists.length === 0) return null;
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h2 className="text-sm font-semibold tracking-wide text-muted-foreground uppercase">Playlists</h2>
      <ul className="flex min-w-0 flex-col gap-2">
        {playlists.map((p) => (
          <li key={p.key}>
            <OfflinePlaylistCard playlist={p} downloads={downloads} onPlayVideo={onPlayVideo} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function OfflinePlaylistCard({ playlist, downloads, onPlayVideo }: { playlist: OfflinePlaylist; downloads: DownloadRecord[]; onPlayVideo: (record: DownloadRecord) => void }) {
  const audio = useAudioActions();
  const [open, setOpen] = useState(false);
  const available = playlistAvailability(playlist.items, downloads);
  const ready = available.filter(Boolean).length;
  const first = available.findIndex(Boolean);

  async function playFrom(index: number) {
    const record = available[index];
    if (!record) return;
    if (playlist.items[index].kind === "watch") return onPlayVideo(record);
    if (!audio) return;
    const result = await audio.playList(listenRun(playlist.items, available, index), 0);
    if (!result.ok) toast.error(result.error ?? "Couldn't play this.");
  }

  return (
    <div className="min-w-0 rounded-xl bg-white/[0.04] ring-1 ring-white/[0.08]">
      <div className="flex min-w-0 items-center gap-3 p-3">
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-primary">
          <span className="flex size-12 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">
            <ListMusic className="size-5" />
          </span>
          <span className="min-w-0">
            <span className="block truncate font-medium">{playlist.name}</span>
            <span className="block text-sm text-muted-foreground">
              {ready === playlist.items.length ? `${ready} ${ready === 1 ? "item" : "items"}` : `${ready} of ${playlist.items.length} on this device`}
            </span>
          </span>
          <ChevronRight className={cn("ml-auto size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
        </button>
        <Button type="button" size="sm" className="shrink-0 gap-1.5 rounded-lg" disabled={first < 0} onClick={() => void playFrom(first)}>
          <Play className="size-3.5" fill="currentColor" /> Play
        </Button>
      </div>
      {open && (
        <ol className="flex flex-col border-t border-white/[0.06] py-1">
          {playlist.items.map((item, i) => {
            const record = available[i];
            const pending = !record ? downloads.find((r) => r.kind === item.kind && r.ownerKind === item.ownerKind && r.ownerId === item.ownerId) : undefined;
            const pct = pending ? percentOf(savedBytes(pending), pending.totalBytes) : null;
            return (
              <li key={`${item.ownerKind}:${item.ownerId}`}>
                <button
                  type="button"
                  disabled={!record}
                  onClick={() => void playFrom(i)}
                  className="flex w-full min-w-0 items-center gap-3 px-3 py-2 text-left transition-colors outline-none hover:bg-white/[0.05] focus-visible:bg-white/[0.05] disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent"
                >
                  <span className="w-6 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{i + 1}</span>
                  {item.kind === "watch" ? <Film className="size-4 shrink-0 text-muted-foreground" /> : <Headphones className="size-4 shrink-0 text-muted-foreground" />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{item.title}</span>
                    {item.subtitle && <span className="block truncate text-xs text-muted-foreground">{item.subtitle}</span>}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {record ? <Play className="size-4 text-foreground" fill="currentColor" aria-label="Play" /> : pending ? (pending.status === "downloading" ? `Downloading${pct === null ? "…" : ` ${pct}%`}` : "Paused") : "Not downloaded"}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

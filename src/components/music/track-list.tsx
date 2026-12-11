"use client";

import { useState } from "react";
import { Check, CloudDownload, ListEnd, ListStart, Loader2, MoreHorizontal, Pause, Play, Radio, Shuffle } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { formatClock } from "@/lib/player/timeline";
import { shuffled } from "@/lib/music/list-queue";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useAudioActions, useAudioPlayer } from "@/components/audio/audio-player-provider";
import { AddToPlaylistMenu, AddToPlaylistSubmenu, NewPlaylistDialog } from "@/components/playlists/add-to-playlist-menu";
import { DownloadButton, DownloadDialogFor, useDownloadsSupported } from "@/components/offline/download-button";
import { RadioButton, useRadio } from "@/components/music/radio-button";

export interface TrackListItem {
  id: string;
  name: string;
  discNumber: number | null;
  trackNumber: number | null;
  durationSeconds: number | null;
  artist: string | null;
  /** Whether this profile has marked it (or the whole album) as listened to. */
  done?: boolean;
}

/** Play and Shuffle for an album: queues every song so it carries on to the next one. */
export function AlbumPlayButtons({ ids, radioArtistId, children }: { ids: string[]; /** Adds a Radio button that starts a radio from this artist. */ radioArtistId?: string; children?: React.ReactNode }) {
  const p = useAudioPlayer();
  const current = p?.book?.titleId;
  // Only "in the album" when it is being played as a list: a song opened on its own has no queue, so Play starts the whole album.
  const inAlbum = !!current && !!p?.listPosition && ids.includes(current);
  const playing = inAlbum && p?.status === "playing";

  async function start(order: string[]) {
    if (!p) return;
    const result = await p.playList(order, 0);
    if (!result.ok) toast.error(result.error ?? "Couldn't start this album.");
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        disabled={!p || ids.length === 0}
        onClick={() => (inAlbum && p ? p.toggle() : start(ids))}
        className="h-12 gap-2.5 rounded-xl px-8 text-base font-semibold shadow-[0_10px_34px_-8px_oklch(0.853_0.163_169/0.7)]"
      >
        {playing ? <Pause className="size-5" fill="currentColor" /> : <Play className="size-5" fill="currentColor" />}
        {playing ? "Pause" : inAlbum ? "Resume" : "Play"}
      </Button>
      <Button variant="secondary" disabled={!p || ids.length === 0} onClick={() => start(shuffled(ids))} className="h-12 gap-2 rounded-xl px-5">
        <Shuffle className="size-4" /> Shuffle
      </Button>
      {radioArtistId && <RadioButton seed={{ artistId: radioArtistId }} />}
      {children}
    </div>
  );
}

/** The songs of an album, in order. Each row's play button plays from that song and carries on through the rest. */
export function TrackList({ tracks, serverId }: { tracks: TrackListItem[]; serverId: string }) {
  const p = useAudioPlayer();
  const ids = tracks.map((t) => t.id);
  const multiDisc = new Set(tracks.map((t) => t.discNumber ?? 1)).size > 1;

  async function playFrom(index: number) {
    if (!p) return;
    if (p.book?.titleId === ids[index]) return p.toggle();
    const result = await p.playList(ids, index);
    if (!result.ok) toast.error(result.error ?? "Couldn't play this song.");
  }

  return (
    <ol className="flex flex-col">
      {tracks.map((t, i) => {
        const isCurrent = p?.book?.titleId === t.id;
        const playing = isCurrent && p?.status === "playing";
        const loading = isCurrent && p?.status === "loading";
        const heading = multiDisc && (i === 0 || t.discNumber !== tracks[i - 1].discNumber) ? `Disc ${t.discNumber ?? 1}` : null;
        return (
          <li key={t.id}>
            {heading && <p className="px-3 pt-4 pb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">{heading}</p>}
            <div className={cn("flex items-center gap-2 rounded-lg py-1.5 pr-1 pl-1.5 transition-colors hover:bg-white/[0.06] sm:gap-3", isCurrent && "bg-white/[0.06]")}>
              <button
                type="button"
                onClick={() => void playFrom(i)}
                disabled={!p}
                aria-label={`${playing ? "Pause" : "Play"} ${t.name}`}
                title={playing ? "Pause" : "Play"}
                className={cn(
                  "flex size-10 shrink-0 items-center justify-center rounded-full transition outline-none hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-40",
                  isCurrent ? "text-primary" : "text-foreground/80 hover:text-foreground"
                )}
              >
                {loading ? <Loader2 className="size-4 animate-spin" /> : playing ? <Pause className="size-4" fill="currentColor" /> : <Play className="size-4" fill="currentColor" />}
              </button>
              <span className="hidden w-6 shrink-0 text-right text-sm text-muted-foreground tabular-nums sm:block">{t.trackNumber ?? "–"}</span>
              <span className="min-w-0 flex-1">
                <span className={cn("block truncate text-sm font-medium", isCurrent && "text-primary")}>{t.name}</span>
                {t.artist && <span className="block truncate text-xs text-muted-foreground">{t.artist}</span>}
              </span>
              {t.done && <Check className="size-4 shrink-0 text-primary" role="img" aria-label="Listened to" />}
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{t.durationSeconds != null ? formatClock(t.durationSeconds) : ""}</span>
              {/* Wide screens show these as buttons; a phone held upright finds them in the More menu. */}
              <div className="hidden items-center gap-1 sm:flex">
                <RadioButton seed={{ songId: t.id }} variant="icon" />
                <DownloadButton serverId={serverId} ownerKind="title" ownerId={t.id} variant="icon" />
                <AddToPlaylistMenu serverId={serverId} target={{ titleId: t.id }} variant="icon" />
              </div>
              <SongMoreMenu serverId={serverId} songId={t.id} name={t.name} />
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * A song's More menu: Play next and Add to queue, and (on narrow screens, where the row has no room for their buttons) radio, download and
 * add to playlist. The dialogs it opens live outside the menu, which closes as they open.
 */
export function SongMoreMenu({ serverId, songId, name }: { serverId: string; songId: string; name: string }) {
  const p = useAudioActions();
  const radio = useRadio({ songId });
  const canDownload = useDownloadsSupported();
  const [dialog, setDialog] = useState<"download" | "playlist" | null>(null);

  async function enqueue(where: "next" | "end") {
    if (!p) return;
    const res = await p.enqueue([songId], where);
    if (!res.ok) return void toast.error(res.error ?? "Couldn't add it.");
    toast.success(res.started ? `Playing “${name}”.` : where === "next" ? `“${name}” plays next.` : `Added “${name}” to the queue.`);
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              aria-label={`More for ${name}`}
              title="More"
              className="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition hover:bg-white/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:outline-none"
            />
          }
        >
          <MoreHorizontal className="size-[18px]" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-52">
          <DropdownMenuItem disabled={!p} onClick={() => void enqueue("next")}>
            <ListStart className="size-4" /> Play next
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!p} onClick={() => void enqueue("end")}>
            <ListEnd className="size-4" /> Add to queue
          </DropdownMenuItem>
          <DropdownMenuSeparator className="sm:hidden" />
          <DropdownMenuItem className="sm:hidden" disabled={!radio.ready || radio.busy} onClick={() => void radio.start()}>
            <Radio className="size-4" /> Start radio
          </DropdownMenuItem>
          {canDownload && (
            <DropdownMenuItem className="sm:hidden" onClick={() => setDialog("download")}>
              <CloudDownload className="size-4" /> Download…
            </DropdownMenuItem>
          )}
          <AddToPlaylistSubmenu serverId={serverId} target={{ titleId: songId }} onNew={() => setDialog("playlist")} className="sm:hidden" />
        </DropdownMenuContent>
      </DropdownMenu>
      {dialog === "download" && <DownloadDialogFor serverId={serverId} ownerKind="title" ownerId={songId} onClose={() => setDialog(null)} />}
      {dialog === "playlist" && <NewPlaylistDialog serverId={serverId} target={{ titleId: songId }} onOpenChange={(open) => !open && setDialog(null)} />}
    </>
  );
}

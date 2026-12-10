"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowDownUp, Check, Loader2, Pause, Play } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { formatRemaining, formatRuntime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { useAudioPlayer } from "@/components/audio/audio-player-provider";
import { MarkDoneButton } from "@/components/library/mark-done-button";
import { episodeQueue, firstToPlay } from "@/lib/podcasts/queue";

export interface EpisodeListItem {
  id: string;
  name: string;
  description: string | null;
  /** ISO date, or null when unknown. */
  releasedAt: string | null;
  durationSeconds: number | null;
  positionSeconds: number;
  finished: boolean;
}

const dateWords = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }) : null;

/** Plays from an episode, carrying on through the unfinished ones after it in the list, each from where it was left. */
function usePlayFrom(episodes: EpisodeListItem[]) {
  const p = useAudioPlayer();
  return {
    p,
    async playFrom(index: number) {
      if (!p) return;
      if (p.book?.titleId === episodes[index]?.id) return p.toggle();
      const result = await p.playList(episodeQueue(episodes, index), 0, { resume: true });
      if (!result.ok) toast.error(result.error ?? "Couldn't play this episode.");
    },
  };
}

/** The podcast's Play button (the episode under way, else the next unfinished one) and the newest/oldest first switch. */
export function PodcastPlayButtons({ podcastId, episodes, oldestFirst, children }: { podcastId: string; episodes: EpisodeListItem[]; oldestFirst: boolean; children?: React.ReactNode }) {
  const { p, playFrom } = usePlayFrom(episodes);
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [saving, setSaving] = useState(false);
  const start = firstToPlay(episodes);
  const current = p?.book?.titleId;
  const inPodcast = !!current && episodes.some((e) => e.id === current);
  const playing = inPodcast && p?.status === "playing";
  const label = playing ? "Pause" : inPodcast ? "Resume" : episodes[start]?.positionSeconds ? "Resume" : "Play";

  async function flipOrder() {
    setSaving(true);
    try {
      const res = await fetch(`/api/podcasts/${podcastId}/prefs`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ oldestFirst: !oldestFirst }) });
      if (!res.ok) throw new Error("failed");
      startRefresh(() => router.refresh());
    } catch {
      toast.error("Couldn't change the order. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        disabled={!p || episodes.length === 0}
        onClick={() => (inPodcast && p ? p.toggle() : playFrom(start))}
        className="h-12 gap-2.5 rounded-xl px-8 text-base font-semibold shadow-[0_10px_34px_-8px_oklch(0.853_0.163_169/0.7)]"
      >
        {playing ? <Pause className="size-5" fill="currentColor" /> : <Play className="size-5" fill="currentColor" />}
        {label}
      </Button>
      <Button variant="secondary" onClick={flipOrder} disabled={saving || refreshing} className="h-12 gap-2 rounded-xl px-5" title="Change the order episodes are listed and played in">
        {saving || refreshing ? <Loader2 className="size-4 animate-spin" /> : <ArrowDownUp className="size-4" />}
        {oldestFirst ? "Oldest first" : "Newest first"}
      </Button>
      {children}
    </div>
  );
}

/** A podcast's episodes: date, name, length (or what is left), a bar for one under way, and its description (more on a press). */
export function EpisodeList({ episodes }: { episodes: EpisodeListItem[] }) {
  const { p, playFrom } = usePlayFrom(episodes);
  const [open, setOpen] = useState<string | null>(null);

  return (
    <ol className="flex flex-col divide-y divide-white/[0.06]">
      {episodes.map((e, i) => {
        const isCurrent = p?.book?.titleId === e.id;
        const playing = isCurrent && p?.status === "playing";
        const loading = isCurrent && p?.status === "loading";
        const started = !e.finished && e.positionSeconds > 0 && !!e.durationSeconds;
        const length = started ? formatRemaining(e.durationSeconds!, e.positionSeconds) : formatRuntime(e.durationSeconds);
        const expanded = open === e.id;
        return (
          <li key={e.id} className="flex gap-3 py-4">
            <button
              type="button"
              onClick={() => playFrom(i)}
              disabled={!p}
              aria-label={playing ? `Pause ${e.name}` : `Play ${e.name}`}
              className={cn(
                "mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-full ring-1 transition",
                isCurrent ? "bg-primary text-primary-foreground ring-primary" : "bg-white/[0.06] text-foreground ring-white/10 hover:bg-white/[0.12]"
              )}
            >
              {loading ? <Loader2 className="size-4 animate-spin" /> : playing ? <Pause className="size-4" fill="currentColor" /> : <Play className="ml-0.5 size-4" fill="currentColor" />}
            </button>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                {dateWords(e.releasedAt) && <span>{dateWords(e.releasedAt)}</span>}
                {length && <span>{length}</span>}
                {e.finished && (
                  <span className="inline-flex items-center gap-1 text-primary">
                    <Check className="size-3.5" /> Played
                  </span>
                )}
              </p>
              <p className={cn("font-medium", isCurrent && "text-primary", e.finished && !isCurrent && "text-muted-foreground")}>{e.name}</p>
              {started && (
                <div className="h-1 w-full max-w-xs overflow-hidden rounded-full bg-white/10" aria-hidden>
                  <div className="h-full bg-primary" style={{ width: `${Math.min(100, (e.positionSeconds / e.durationSeconds!) * 100)}%` }} />
                </div>
              )}
              {e.description && (
                <button type="button" onClick={() => setOpen(expanded ? null : e.id)} className="text-left text-sm whitespace-pre-line text-muted-foreground hover:text-foreground">
                  <span className={cn(!expanded && "line-clamp-2")}>{e.description}</span>
                </button>
              )}
            </div>
            <div className="shrink-0 self-center">
              <MarkDoneButton kind="title" id={e.id} done={e.finished} media="listen" variant="icon" />
            </div>
          </li>
        );
      })}
    </ol>
  );
}

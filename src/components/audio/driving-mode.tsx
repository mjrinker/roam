"use client";

import { useEffect, useRef } from "react";
import { Artwork as Image } from "@/components/ui/artwork";
import { Headphones, Loader2, Pause, Play, RotateCcw, RotateCw, SkipBack, SkipForward, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatClock } from "@/lib/player/timeline";
import { SKIP_BACK_SECONDS, SKIP_FORWARD_SECONDS, useAudioPlayer, type AudioBook } from "@/components/audio/audio-player-provider";

/**
 * Which buttons driving mode puts either side of Play. Songs step between songs; anything spoken (a book, an episode, a lecture) jumps back
 * and forward in time, and, when it is one of a list (episodes played on), also gets smaller buttons for the previous and next one.
 */
export function drivingLayout(book: Pick<AudioBook, "albumId" | "podcastId" | "chapters">, inList: boolean): "songs" | "spoken" {
  if (book.albumId) return "songs";
  return inList && !book.podcastId && book.chapters.length === 0 ? "songs" : "spoken";
}

/** Keeps the screen on while driving mode is open (where the browser allows it), asking again when the page comes back into view. */
export function useScreenWakeLock(active: boolean) {
  useEffect(() => {
    if (!active) return;
    type Sentinel = { release(): Promise<void> };
    const api = (navigator as unknown as { wakeLock?: { request(type: "screen"): Promise<Sentinel> } }).wakeLock;
    if (!api) return;
    let lock: Sentinel | null = null;
    let done = false;
    const ask = () => {
      if (done || document.visibilityState !== "visible") return;
      api.request("screen").then(
        (l) => {
          if (done) void l.release();
          else lock = l;
        },
        () => undefined // refused (battery saver, say): the screen just sleeps as usual
      );
    };
    ask();
    document.addEventListener("visibilitychange", ask);
    return () => {
      done = true;
      document.removeEventListener("visibilitychange", ask);
      void lock?.release().catch(() => undefined);
    };
  }, [active]);
}

function BigButton({ label, className, children, ...props }: React.ComponentProps<"button"> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full bg-white/10 text-white transition outline-none active:scale-95 active:bg-white/20 focus-visible:ring-4 focus-visible:ring-primary disabled:opacity-30",
        className
      )}
      {...props}
    >
      {children}
    </button>
  );
}

/**
 * Driving mode: the player filling the screen, in large type with large, well-spaced buttons, for a phone in a car mount. Nothing on it
 * can be set off by a brush of the hand (no seek bar to drag, no menus): play and pause, the two buttons either side, and leaving.
 */
export function DrivingMode({ onClose }: { onClose: () => void }) {
  const p = useAudioPlayer();
  const exitRef = useRef<HTMLButtonElement>(null);
  const book = p?.book ?? null;
  useScreenWakeLock(!!book);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    exitRef.current?.focus();
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [onClose]);

  // The player closed (or nothing is loaded): there is nothing to drive.
  useEffect(() => {
    if (!book) onClose();
  }, [book, onClose]);
  if (!p || !book) return null;

  const playing = p.status === "playing";
  const busy = p.status === "loading" || (p.buffering && p.status !== "paused");
  const list = p.listPosition;
  const layout = drivingLayout(book, !!list);
  const chapter = p.chapterIndex >= 0 ? book.chapters[p.chapterIndex] : null;
  const byline = layout === "songs" ? book.authors.join(", ") : (book.seriesName ?? book.authors.join(", "));
  const where = [chapter?.title, list ? `${list.index + 1} of ${list.length}` : null].filter(Boolean).join(" · ");
  const atEnd = !list || list.index + 1 >= list.length;
  const progress = book.durationSeconds > 0 ? Math.min(1, p.position / book.durationSeconds) : 0;

  return (
    <div role="dialog" aria-modal="true" aria-label="Driving mode" className="fixed inset-0 z-[60] flex flex-col bg-black text-white">
      <div className="flex items-center justify-between gap-4 px-5 pt-[max(1rem,env(safe-area-inset-top))] pb-2">
        <p className="text-lg font-semibold tracking-wide text-white/60 uppercase">Driving</p>
        <BigButton ref={exitRef} label="Leave driving mode" onClick={onClose} className="size-16">
          <X className="size-8" />
        </BigButton>
      </div>

      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-6 px-6 landscape:flex-row landscape:gap-10">
        <div className="relative aspect-square w-full max-w-[min(18rem,32dvh)] shrink-0 overflow-hidden rounded-3xl bg-white/10 landscape:max-w-[min(16rem,45dvh)]">
          {book.coverUrl ? (
            <Image src={book.coverUrl} alt="" fill sizes="288px" className="object-cover" />
          ) : (
            <span className="flex h-full items-center justify-center text-white/50">
              <Headphones className="size-20" />
            </span>
          )}
        </div>
        <div className="flex w-full max-w-3xl min-w-0 flex-col items-center gap-2 text-center landscape:items-start landscape:text-left">
          <h2 className="line-clamp-2 text-4xl leading-tight font-bold text-balance sm:text-5xl">{book.name}</h2>
          {byline && <p className="line-clamp-1 text-2xl text-white/70 sm:text-3xl">{byline}</p>}
          {where && <p className="line-clamp-1 text-xl text-primary sm:text-2xl">{where}</p>}
          {p.status === "error" && <p className="text-xl text-red-400">{p.error ?? "Playback error"}</p>}
        </div>
      </div>

      <div className="flex flex-col gap-6 px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <div className="flex flex-col gap-2">
          <div className="h-2.5 overflow-hidden rounded-full bg-white/15" role="progressbar" aria-label="Progress" aria-valuemin={0} aria-valuemax={Math.floor(book.durationSeconds)} aria-valuenow={Math.floor(p.position)}>
            <div className="h-full rounded-full bg-primary" style={{ width: `${progress * 100}%` }} />
          </div>
          <div className="flex justify-between text-xl text-white/70 tabular-nums">
            <span>{formatClock(Math.min(p.position, book.durationSeconds))}</span>
            <span>-{formatClock(Math.max(0, book.durationSeconds - p.position))}</span>
          </div>
        </div>

        <div className="flex items-center justify-evenly gap-4">
          {layout === "songs" ? (
            <BigButton label="Previous song" onClick={p.previous} className="size-24">
              <SkipBack className="size-11" fill="currentColor" />
            </BigButton>
          ) : (
            <BigButton label={`Back ${SKIP_BACK_SECONDS} seconds`} onClick={() => p.skip(-SKIP_BACK_SECONDS)} className="size-24 flex-col gap-0.5">
              <RotateCcw className="size-10" />
              <span className="text-base font-semibold tabular-nums">{SKIP_BACK_SECONDS}</span>
            </BigButton>
          )}
          <BigButton label={playing ? "Pause" : "Play"} onClick={p.toggle} className="size-36 bg-primary text-primary-foreground active:bg-primary/80">
            {busy ? <Loader2 className="size-16 animate-spin" /> : playing ? <Pause className="size-16" fill="currentColor" /> : <Play className="size-16 translate-x-1" fill="currentColor" />}
          </BigButton>
          {layout === "songs" ? (
            <BigButton label="Next song" onClick={p.next} disabled={atEnd} className="size-24">
              <SkipForward className="size-11" fill="currentColor" />
            </BigButton>
          ) : (
            <BigButton label={`Forward ${SKIP_FORWARD_SECONDS} seconds`} onClick={() => p.skip(SKIP_FORWARD_SECONDS)} className="size-24 flex-col gap-0.5">
              <RotateCw className="size-10" />
              <span className="text-base font-semibold tabular-nums">{SKIP_FORWARD_SECONDS}</span>
            </BigButton>
          )}
        </div>

        {layout === "spoken" && list && (
          <div className="flex justify-center gap-4">
            <BigButton label="Previous" onClick={p.previous} className="h-16 flex-1 gap-3 rounded-2xl px-6 text-xl font-semibold sm:max-w-56">
              <SkipBack className="size-7" fill="currentColor" /> Previous
            </BigButton>
            <BigButton label="Next" onClick={p.next} disabled={atEnd} className="h-16 flex-1 gap-3 rounded-2xl px-6 text-xl font-semibold sm:max-w-56">
              Next <SkipForward className="size-7" fill="currentColor" />
            </BigButton>
          </div>
        )}
      </div>
    </div>
  );
}

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { BookImage, ChevronLeft, ChevronRight, Loader2, Pause, Play, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useAudioPlayer } from "@/components/audio/audio-player-provider";
import { useScreenWakeLock } from "@/components/audio/driving-mode";

/** Each picture book's "turn pages automatically" choice, remembered in this browser. */
const AUTO_KEY = (titleId: string) => `roam.readAlong.auto.${titleId}`;

/**
 * The page to show for the chapter playing: chapter N is page N. Before the first chapter, or with no chapters, the first page; past the
 * last page (more chapters than pages), the last one.
 */
export function pageForChapter(chapterIndex: number, pageCount: number): number {
  if (pageCount <= 0) return 0;
  return Math.min(Math.max(chapterIndex, 0), pageCount - 1);
}

/**
 * What turning to `page` does: a page with a chapter of its own moves the audio there ("chapter"); a page past the last chapter (more
 * pages than chapters, or none) is only shown ("show").
 */
export function turnTo(page: number, chapterCount: number): "chapter" | "show" {
  return page < chapterCount ? "chapter" : "show";
}

export function pageUrl(titleId: string, page: number, fileId: string): string {
  return `/api/titles/${titleId}/pages/${page}?v=${encodeURIComponent(fileId)}`;
}

/**
 * A picture book read along with its audio: the page of the chapter playing, full screen. Pages turn by themselves as the chapters
 * change, or (turned off) the audio stops at the end of each page until the reader turns it. Swipe, tap the sides, or use the arrow
 * keys to turn; space plays and pauses.
 */
export function ReadAlongButton({ titleId, title, pageFileIds }: { titleId: string; title: string; pageFileIds: string[] }) {
  const p = useAudioPlayer();
  const [open, setOpen] = useState(false);
  const [opening, setOpening] = useState(false);

  async function onOpen() {
    if (!p) return;
    if (p.book?.titleId !== titleId) {
      setOpening(true);
      const result = await p.load(titleId, { autoplay: false });
      setOpening(false);
      if (!result.ok) {
        toast.error(result.error ?? "Couldn't open this book.");
        return;
      }
    }
    setOpen(true);
  }

  return (
    <>
      <Button variant="secondary" onClick={onOpen} disabled={!p || opening} className="h-12 gap-2.5 rounded-xl px-6 text-base font-semibold">
        {opening ? <Loader2 className="size-5 animate-spin" /> : <BookImage className="size-5" />}
        Read along
      </Button>
      {open && <ReadAlongView titleId={titleId} title={title} pageFileIds={pageFileIds} onClose={() => setOpen(false)} />}
    </>
  );
}

function ReadAlongView({ titleId, title, pageFileIds, onClose }: { titleId: string; title: string; pageFileIds: string[]; onClose: () => void }) {
  const p = useAudioPlayer();
  const pageCount = pageFileIds.length;
  const isCurrent = p?.book?.titleId === titleId;
  const chapterCount = isCurrent ? (p?.book?.chapters.length ?? 0) : 0;
  const chapterIndex = isCurrent ? (p?.chapterIndex ?? -1) : -1;
  const playing = isCurrent && p?.status === "playing";
  const held = isCurrent && !!p?.pageHeld;

  const [auto, setAuto] = useState(true);
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- read once after mount: the server render can't know this browser's choice
      if (localStorage.getItem(AUTO_KEY(titleId)) === "0") setAuto(false);
    } catch {
      // no storage: pages turn by themselves
    }
  }, [titleId]);

  // Off: the player stops at the end of each page. Only while this view is open, so the book plays on as usual elsewhere.
  const holdAtPageEnds = p?.holdAtPageEnds;
  useEffect(() => {
    holdAtPageEnds?.(auto ? null : titleId);
    return () => holdAtPageEnds?.(null);
  }, [auto, titleId, holdAtPageEnds]);

  function changeAuto(next: boolean) {
    setAuto(next);
    try {
      localStorage.setItem(AUTO_KEY(titleId), next ? "1" : "0");
    } catch {
      // not remembered
    }
  }

  // A page shown by hand past the chapters (more pages than chapters): kept until the chapter playing changes.
  const [shownByHand, setShownByHand] = useState<{ chapter: number; page: number } | null>(null);
  const fromChapter = pageForChapter(chapterIndex, pageCount);
  const page = shownByHand && shownByHand.chapter === chapterIndex ? shownByHand.page : fromChapter;

  const goTo = useCallback(
    (target: number) => {
      if (!p || target < 0 || target >= pageCount) return;
      if (turnTo(target, chapterCount) === "chapter") {
        setShownByHand(null);
        p.jumpToChapter(target);
        // Read page by page, turning the page is "read me this one"; turning by itself, a turn keeps playing or paused as it was.
        if (!auto) p.play();
      } else {
        setShownByHand({ chapter: chapterIndex, page: target });
      }
    },
    [p, pageCount, chapterCount, chapterIndex, auto]
  );
  const next = useCallback(() => goTo(page + 1), [goTo, page]);
  const previous = useCallback(() => goTo(page - 1), [goTo, page]);
  const toggle = p?.toggle;

  useScreenWakeLock(true);

  // Full screen: the page behind doesn't scroll, and keys turn pages.
  useEffect(() => {
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") onClose();
      else if (ev.key === "ArrowRight" || ev.key === "PageDown") next();
      else if (ev.key === "ArrowLeft" || ev.key === "PageUp") previous();
      else if (ev.key === " " && !(ev.target instanceof HTMLButtonElement || ev.target instanceof HTMLInputElement)) {
        ev.preventDefault();
        toggle?.();
      } else return;
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = before;
      window.removeEventListener("keydown", onKey);
    };
  }, [next, previous, toggle, onClose]);

  // The next page is fetched ahead, so turning to it is instant.
  useEffect(() => {
    if (page + 1 >= pageCount) return;
    const img = new window.Image();
    img.src = pageUrl(titleId, page + 1, pageFileIds[page + 1]);
  }, [page, pageCount, titleId, pageFileIds]);

  // Swipes turn pages; a tap on the left or right third does too.
  const swipe = useRef<{ x: number; y: number } | null>(null);
  function onPointerDown(ev: React.PointerEvent) {
    swipe.current = { x: ev.clientX, y: ev.clientY };
  }
  function onPointerUp(ev: React.PointerEvent) {
    const start = swipe.current;
    swipe.current = null;
    if (!start) return;
    const dx = ev.clientX - start.x;
    const dy = ev.clientY - start.y;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) {
      if (dx < 0) next();
      else previous();
      return;
    }
    if (Math.abs(dx) < 10 && Math.abs(dy) < 10) {
      const box = (ev.currentTarget as HTMLElement).getBoundingClientRect();
      const at = (ev.clientX - box.left) / box.width;
      if (at < 1 / 3) previous();
      else if (at > 2 / 3) next();
      else toggle?.();
    }
  }

  return (
    <div role="dialog" aria-modal="true" aria-label={`Read along: ${title}`} className="fixed inset-0 z-[60] flex flex-col bg-black text-white">
      <header className="flex items-center gap-3 px-4 py-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{title}</p>
          <p className="text-xs text-white/60" aria-live="polite">
            Page {page + 1} of {pageCount}
          </p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close read along" className="rounded-full p-2 text-white/80 hover:bg-white/10 hover:text-white">
          <X className="size-6" />
        </button>
      </header>

      <div
        className="relative flex min-h-0 flex-1 touch-pan-y items-center justify-center px-2 select-none"
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- a private, cookie-authorised image the optimiser can't fetch */}
        <img
          key={page}
          src={pageUrl(titleId, page, pageFileIds[page])}
          alt={`Page ${page + 1}`}
          draggable={false}
          className="max-h-full max-w-full object-contain"
        />
        {held && (
          <p className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-black/70 px-4 py-2 text-sm text-white ring-1 ring-white/20">
            Turn the page to keep reading
          </p>
        )}
      </div>

      <div className="flex flex-col gap-3 px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <input
          type="range"
          min={1}
          max={pageCount}
          value={page + 1}
          onChange={(ev) => goTo(Number(ev.target.value) - 1)}
          aria-label="Page"
          className="w-full accent-[var(--color-primary)]"
        />
        <div className="flex items-center justify-between gap-3">
          <label className="flex cursor-pointer items-center gap-2 text-sm text-white/80">
            <button
              type="button"
              role="switch"
              aria-checked={auto}
              onClick={() => changeAuto(!auto)}
              className={cn("relative h-6 w-11 shrink-0 rounded-full transition-colors", auto ? "bg-primary" : "bg-white/20")}
            >
              <span className={cn("absolute top-0.5 left-0.5 size-5 rounded-full bg-white transition-transform", auto && "translate-x-5")} />
            </button>
            <span>Turn pages automatically</span>
          </label>
          <div className="flex items-center gap-2">
            <button type="button" onClick={previous} disabled={page === 0} aria-label="Previous page" className="rounded-full p-3 hover:bg-white/10 disabled:opacity-30">
              <ChevronLeft className="size-7" />
            </button>
            <button
              type="button"
              onClick={() => toggle?.()}
              aria-label={playing ? "Pause" : "Play"}
              className="flex size-14 items-center justify-center rounded-full bg-white text-black hover:bg-white/90"
            >
              {isCurrent && p?.status === "loading" ? (
                <Loader2 className="size-6 animate-spin" />
              ) : playing ? (
                <Pause className="size-6" fill="currentColor" />
              ) : (
                <Play className="size-6 translate-x-0.5" fill="currentColor" />
              )}
            </button>
            <button
              type="button"
              onClick={next}
              disabled={page >= pageCount - 1}
              aria-label="Next page"
              className={cn("rounded-full p-3 hover:bg-white/10 disabled:opacity-30", held && "animate-pulse bg-white/15")}
            >
              <ChevronRight className="size-7" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * A short record of what a video player's media elements did (their events, with the element's state at each) and what the player
 * did to them, kept in memory and sent for a server admin when playback doesn't get going or the player is left. It is how a video that
 * won't play on one device is understood without that device at hand. Holds no video address, only the host it came from.
 */
import type { ElementState } from "./stall-info";

export const MEDIA_EVENTS = [
  "loadstart", "loadedmetadata", "loadeddata", "canplay", "canplaythrough", "play", "playing", "pause", "waiting", "stalled", "suspend",
  "seeking", "seeked", "ended", "error", "abort", "emptied", "timeupdate", "ratechange",
] as const;

/** At most this many entries are kept: the latest. */
const MAX_ENTRIES = 300;

export type LogEntry = Record<string, string | number | boolean | null>;

export interface PlayerLog {
  /** An element's event, with its state then. Time updates are kept at most once a second each, or they would crowd out the rest. */
  event(name: string, slot: number, el: ElementState & { src?: string }): void;
  /** Something the player did ("press play", "nudge", "reload"), with any details. */
  note(what: string, details?: LogEntry): void;
  entries(): LogEntry[];
  /** True once something was tried that may not have worked: worth sending when the player is left. */
  readonly eventful: boolean;
  clear(): void;
}

/** The host a link points at (never the address, which can carry an access token). */
export function hostOf(src: string | undefined): string | null {
  if (!src) return null;
  if (src.startsWith("blob:")) return "blob";
  try {
    return new URL(src).host;
  } catch {
    return "?";
  }
}

export function createPlayerLog(now: () => number = () => Date.now()): PlayerLog {
  const opened = now();
  let entries: LogEntry[] = [];
  const lastTick = new Map<number, number>();
  let eventful = false;
  const push = (e: LogEntry) => {
    entries.push({ t: now() - opened, ...e });
    if (entries.length > MAX_ENTRIES) entries = entries.slice(-MAX_ENTRIES);
  };
  return {
    event(name, slot, el) {
      if (name === "timeupdate") {
        const at = now();
        if (at - (lastTick.get(slot) ?? -Infinity) < 1000) return;
        lastTick.set(slot, at);
      }
      if (name === "stalled" || name === "error" || name === "waiting") eventful = true;
      const ends: string[] = [];
      for (let i = 0; i < Math.min(el.buffered.length, 3); i++) ends.push(`${el.buffered.start(i).toFixed(1)}-${el.buffered.end(i).toFixed(1)}`);
      push({
        e: name,
        s: slot,
        ct: Number(el.currentTime.toFixed(2)),
        d: Number.isFinite(el.duration) ? Number(el.duration.toFixed(1)) : null,
        rs: el.readyState,
        ns: el.networkState,
        p: el.paused,
        sk: el.seeking,
        b: ends.join(" ") || null,
        err: el.error ? el.error.code : null,
        ...(name === "loadstart" ? { host: hostOf(el.src) } : {}),
      });
    },
    note(what, details = {}) {
      eventful = true;
      push({ e: `@${what}`, ...details });
    },
    entries: () => entries,
    get eventful() {
      return eventful;
    },
    clear() {
      entries = [];
      eventful = false;
      lastTick.clear();
    },
  };
}

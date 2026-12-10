/**
 * When the addresses a video plays from stop working. A storage link (Box, Google Drive) lasts about an hour; a video left paused longer
 * than that can't carry on from the link it was loaded with, and a phone doesn't say so: pressing play simply does nothing. The player
 * notes each manifest's links here and, before playing again, asks whether the one loaded has run out (or is about to), so it can load
 * the same place afresh instead.
 */

/** A link this close to running out is treated as run out: reading on from it would fail a moment later. */
export const LINK_EXPIRY_MARGIN_MS = 60_000;

export interface LinkExpiry {
  /** Remembers when every link in a manifest runs out. */
  note(manifest: { expiresAt: string; segments: { url: string }[] }): void;
  /** True when this address is a storage link that has run out (or nearly). An address never noted (a file on this device) never does. */
  expired(src: string, now?: number): boolean;
}

export function createLinkExpiry(base = typeof location === "undefined" ? "http://localhost/" : location.href): LinkExpiry {
  const until = new Map<string, number>();
  // An element reports its address in full; a manifest can give one relative to the page, and the player may add a start time to it.
  const key = (url: string) => {
    try {
      const u = new URL(url, base);
      u.hash = ""; // a start time asked for in the address ("#t=600") is the same link
      return u.href;
    } catch {
      return url;
    }
  };
  return {
    note(manifest) {
      const at = new Date(manifest.expiresAt).getTime();
      if (!Number.isFinite(at)) return;
      for (const s of manifest.segments) if (s.url && !s.url.startsWith("blob:")) until.set(key(s.url), at);
    },
    expired(src, now = Date.now()) {
      if (!src) return false;
      const at = until.get(key(src));
      return at !== undefined && at - now < LINK_EXPIRY_MARGIN_MS;
    },
  };
}

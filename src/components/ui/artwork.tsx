"use client";

import Image, { type ImageProps } from "next/image";
import { imageQuality } from "@/lib/player/data-saver";
import { useDataSaver } from "@/components/ui/data-saver-context";

/**
 * `next/image` for a title's poster or backdrop. Images Roam serves itself (`/api/...`, e.g. a video's
 * embedded cover) sit behind the viewer's login, so they must NOT go through Next's image optimizer:
 * it caches by URL alone, which could hand one viewer's cached copy to another who was never allowed
 * to see it. Those load straight from the (private, per-session) route; everything else (TMDB, Audible)
 * is optimized as before. Use this, never `next/image`, wherever a title's artwork is drawn.
 * With the profile's data saver on, optimized pictures are fetched at lower quality.
 */
/** The hosts next.config's images.remotePatterns lets the optimizer fetch from (keep the two in step). */
export const OPTIMIZED_IMAGE_HOSTS = [/^image\.tmdb\.org$/, /^m\.media-amazon\.com$/, /(^|\.)mzstatic\.com$/];

function optimizedHost(src: string): boolean {
  try {
    const url = new URL(src);
    return url.protocol === "https:" && OPTIMIZED_IMAGE_HOSTS.some((re) => re.test(url.hostname));
  } catch {
    return false;
  }
}

export function Artwork({ alt, ...props }: ImageProps) {
  const own = typeof props.src === "string" && props.src.startsWith("/api/");
  // A picture from any other site (a podcast feed's) can't go through the optimizer, which only takes the hosts next.config names: it
  // loads as it is.
  const elsewhere = typeof props.src === "string" && /^https?:\/\//i.test(props.src) && !optimizedHost(props.src);
  const saver = useDataSaver();
  return <Image {...props} alt={alt} unoptimized={own || elsewhere || props.unoptimized} quality={props.quality ?? imageQuality(saver)} />;
}

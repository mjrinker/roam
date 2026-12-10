import Link from "next/link";
import { Podcast } from "lucide-react";
import { Artwork as Image } from "@/components/ui/artwork";
import type { PodcastCard } from "@/lib/podcasts/browse";

/** A library's podcasts as square tiles: picture, name, author, and how many episodes this profile hasn't finished. */
export function PodcastGrid({ serverId, podcasts }: { serverId: string; podcasts: PodcastCard[] }) {
  if (podcasts.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-white/10 px-6 py-16 text-center">
        <Podcast className="size-8 text-muted-foreground/60" />
        <p className="text-sm text-muted-foreground">No podcasts yet. Put a folder per podcast in this library&apos;s storage folder, with its episodes inside, then scan.</p>
      </div>
    );
  }
  return (
    <ul className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
      {podcasts.map((p) => (
        <li key={p.id}>
          <Link href={`/s/${serverId}/podcast/${p.id}`} className="group flex flex-col gap-2">
            <div className="relative aspect-square overflow-hidden rounded-xl bg-muted ring-1 ring-white/10 transition-transform group-hover:scale-[1.02]">
              {p.artworkUrl ? (
                <Image src={p.artworkUrl} alt="" fill sizes="(min-width: 1024px) 20vw, (min-width: 640px) 30vw, 45vw" className="object-cover" />
              ) : (
                <div className="flex h-full items-center justify-center bg-gradient-to-br from-secondary via-muted to-background">
                  <Podcast className="size-10 text-muted-foreground/60" />
                </div>
              )}
              {p.unplayedCount > 0 && (
                <span className="absolute top-2 right-2 rounded-full bg-primary px-2 py-0.5 text-xs font-semibold text-primary-foreground shadow" aria-label={`${p.unplayedCount} unplayed`}>
                  {p.unplayedCount}
                </span>
              )}
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium group-hover:text-primary">{p.name}</p>
              <p className="truncate text-xs text-muted-foreground">{p.author ?? `${p.episodeCount} ${p.episodeCount === 1 ? "episode" : "episodes"}`}</p>
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}

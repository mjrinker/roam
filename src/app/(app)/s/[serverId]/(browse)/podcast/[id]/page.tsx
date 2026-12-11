import { notFound } from "next/navigation";
import { ExternalLink, Podcast } from "lucide-react";
import { Artwork as Image } from "@/components/ui/artwork";
import { requireServerMember } from "@/lib/auth/guards";
import { libraryActor } from "@/lib/content/library-access";
import { db } from "@/lib/db/client";
import { isUuid } from "@/lib/playlists/http";
import { getPodcast } from "@/lib/podcasts/browse";
import { Breadcrumbs } from "@/components/shell/breadcrumbs";
import { EpisodeList, PodcastPlayButtons, type EpisodeListItem } from "@/components/podcasts/episode-list";
import { RemoveFeedButton } from "@/components/podcasts/feed-admin";

export default async function PodcastPage({ params }: PageProps<"/s/[serverId]/podcast/[id]">) {
  const { serverId, id } = await params;
  if (!isUuid(id)) notFound();
  const { profile, viewer, role } = await requireServerMember(serverId);
  const page = await getPodcast(db, { actor: libraryActor({ profile, role }, serverId), viewer, podcastId: id });
  if (!page) notFound();
  const { podcast, oldestFirst } = page;
  const episodes: EpisodeListItem[] = page.episodes.map((e) => ({ ...e, releasedAt: e.releasedAt ? new Date(e.releasedAt).toISOString() : null }));
  const unplayed = podcast.unplayedCount;

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-8 px-4 py-8 sm:px-8">
      <Breadcrumbs serverId={serverId} trail={[{ label: podcast.libraryName, href: `/s/${serverId}/library/${podcast.libraryId}` }, { label: podcast.name }]} />
      <header className="flex flex-col items-center gap-6 sm:flex-row sm:items-end">
        <div className="relative aspect-square w-52 shrink-0 overflow-hidden rounded-2xl bg-muted shadow-[0_30px_70px_-20px_rgba(0,0,0,0.9)] ring-1 ring-white/10 sm:w-60">
          {podcast.artworkUrl ? (
            <Image src={podcast.artworkUrl} alt={`${podcast.name} artwork`} fill sizes="240px" className="object-cover" priority />
          ) : (
            <div className="flex h-full items-center justify-center bg-gradient-to-br from-secondary via-muted to-background">
              <Podcast className="size-16 text-muted-foreground/60" />
            </div>
          )}
        </div>
        <div className="flex min-w-0 flex-col items-center gap-3 text-center sm:items-start sm:text-left">
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Podcast</p>
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{podcast.name}</h1>
          <p className="text-sm text-muted-foreground">
            {[podcast.author, `${podcast.episodeCount} ${podcast.episodeCount === 1 ? "episode" : "episodes"}`, unplayed > 0 ? `${unplayed} unplayed` : "All played"].filter(Boolean).join(" · ")}
          </p>
          <PodcastPlayButtons podcastId={podcast.id} episodes={episodes} oldestFirst={oldestFirst}>
            {(podcast.source === "feed" || podcast.followsFeed) && role === "admin" && viewer.role !== "limited" && (
              <RemoveFeedButton serverId={serverId} libraryId={podcast.libraryId} podcastId={podcast.id} name={podcast.name} keepsFiles={podcast.source === "folder"} />
            )}
            {podcast.websiteUrl && /^https?:\/\//i.test(podcast.websiteUrl) && (
              <a href={podcast.websiteUrl} target="_blank" rel="noopener noreferrer" className="inline-flex h-12 items-center gap-2 rounded-xl px-3 text-sm text-muted-foreground hover:text-foreground">
                <ExternalLink className="size-4" /> Website
              </a>
            )}
          </PodcastPlayButtons>
        </div>
      </header>
      {podcast.description && <p className="max-w-3xl text-sm whitespace-pre-line text-muted-foreground">{podcast.description}</p>}
      <EpisodeList episodes={episodes} />
    </div>
  );
}

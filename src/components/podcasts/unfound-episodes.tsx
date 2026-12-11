/** Podcast files that couldn't be found in their show's feed (or Apple's list), so they have no air date of their own. */
export interface UnfoundEpisodeRow {
  id: string;
  fileName: string | null;
  podcastName: string;
  libraryName: string;
}

export function UnfoundEpisodes({ episodes }: { episodes: UnfoundEpisodeRow[] }) {
  if (episodes.length === 0) return null;
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold">Podcast files not found in their feed</h2>
      <p className="text-sm text-muted-foreground">
        Neither these files&apos; names nor their tags match an episode in the show&apos;s feed or on Apple Podcasts, so they&apos;re dated by
        their tags, a date in their name, or when they were added to storage. To fix one, rename the file to the episode&apos;s title, or start its name with the date it came
        out (&quot;2024-03-05 - Title.mp3&quot;). Episodes old enough to have left the show&apos;s feed can&apos;t be found, so a date in the
        name is the only fix for those.
      </p>
      <div className="flex flex-col divide-y divide-border rounded-md border">
        {episodes.map((e) => (
          <div key={e.id} className="flex flex-col gap-0.5 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
            <span className="min-w-0 truncate text-sm">{e.fileName ?? "(no file)"}</span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {e.podcastName} · {e.libraryName}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

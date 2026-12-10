/** What plays when an episode is chosen: it, then the episodes after it in the list that this profile hasn't finished. Pure. */
export function episodeQueue(episodes: readonly { id: string; finished: boolean }[], index: number): string[] {
  const chosen = episodes[index];
  if (!chosen) return [];
  return [chosen.id, ...episodes.slice(index + 1).filter((e) => !e.finished).map((e) => e.id)];
}

/** The episode the podcast's Play button starts: the first in the list that was started and not finished, else the first not finished, else the first. */
export function firstToPlay(episodes: readonly { finished: boolean; positionSeconds: number }[]): number {
  const started = episodes.findIndex((e) => !e.finished && e.positionSeconds > 0);
  if (started >= 0) return started;
  const fresh = episodes.findIndex((e) => !e.finished);
  return fresh >= 0 ? fresh : 0;
}

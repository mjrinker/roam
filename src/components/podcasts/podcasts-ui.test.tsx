import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));

import { PodcastGrid } from "./podcast-grid";
import { EpisodeList, PodcastPlayButtons, type EpisodeListItem } from "./episode-list";

const episodes: EpisodeListItem[] = [
  { id: "e1", name: "New One", description: "Line one\nLine two", releasedAt: "2024-03-05T12:00:00.000Z", durationSeconds: 3600, positionSeconds: 900, finished: false },
  { id: "e2", name: "Old One", description: null, releasedAt: null, durationSeconds: 1800, positionSeconds: 0, finished: true },
];

describe("podcast pages", () => {
  it("tiles each podcast with its link, picture and unplayed count, and says how to add some when there are none", () => {
    const html = renderToStaticMarkup(
      <PodcastGrid serverId="s1" podcasts={[{ id: "p1", name: "Show", author: "Host", artworkUrl: "/a.jpg", episodeCount: 3, unplayedCount: 2, latestAt: null }]} />
    );
    expect(html).toContain('href="/s/s1/podcast/p1"');
    expect(html).toContain("Host");
    expect(html).toContain('aria-label="2 unplayed"');
    expect(renderToStaticMarkup(<PodcastGrid serverId="s1" podcasts={[]} />)).toContain("a folder per podcast");
  });

  it("lists episodes with date, what is left of one under way, and played ones marked", () => {
    const html = renderToStaticMarkup(<EpisodeList episodes={episodes} />);
    expect(html).toContain("Mar 5, 2024");
    expect(html).toContain("45 min left");
    expect(html).toContain("Played");
    expect(html).toContain("30m"); // the played one shows its length
    expect(html).toContain('aria-label="Play New One"');
  });

  it("offers Resume for an episode under way, and the order chosen", () => {
    const html = renderToStaticMarkup(<PodcastPlayButtons podcastId="p1" episodes={episodes} oldestFirst={false} />);
    expect(html).toContain("Resume");
    expect(html).toContain("Newest first");
    expect(renderToStaticMarkup(<PodcastPlayButtons podcastId="p1" episodes={episodes} oldestFirst />)).toContain("Oldest first");
  });
});

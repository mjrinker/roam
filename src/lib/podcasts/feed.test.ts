import { describe, expect, it } from "vitest";
import { htmlToText, parseDuration, parseFeed } from "./feed";

const FEED = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:content="http://purl.org/rss/1.0/modules/content/">
<channel>
  <title>Hardcore History</title>
  <link>https://www.dancarlin.com</link>
  <itunes:author>Dan Carlin</itunes:author>
  <description><![CDATA[<p>History, <b>hard</b>core.</p><p>Second &amp; last.</p>]]></description>
  <itunes:image href="https://img.example/show.jpg"/>
  <image><url>https://img.example/old.jpg</url></image>
  <item>
    <title>Supernova in the East I</title>
    <guid isPermaLink="false">dchha62</guid>
    <pubDate>Sat, 14 Jul 2018 20:00:00 +0000</pubDate>
    <enclosure url="https://cdn.example/dchha62.mp3" length="1" type="audio/mpeg"/>
    <itunes:duration>4:28:11</itunes:duration>
    <content:encoded><![CDATA[<p>The first part.</p>]]></content:encoded>
    <itunes:image href="https://img.example/ep.jpg"/>
  </item>
  <item>
    <title>No guid</title>
    <enclosure url="https://cdn.example/x.mp3" type="audio/mpeg"/>
    <pubDate>not a date</pubDate>
    <itunes:duration>3723</itunes:duration>
  </item>
  <item><description>nothing to play or call it</description></item>
</channel></rss>`;

describe("reading a podcast feed", () => {
  it("reads the show and its episodes", () => {
    const feed = parseFeed(FEED)!;
    expect(feed).toMatchObject({ title: "Hardcore History", author: "Dan Carlin", imageUrl: "https://img.example/show.jpg", websiteUrl: "https://www.dancarlin.com", description: "History, hardcore.\nSecond & last." });
    expect(feed.episodes).toEqual([
      { guid: "dchha62", title: "Supernova in the East I", description: "The first part.", publishedAt: new Date("2018-07-14T20:00:00Z"), audioUrl: "https://cdn.example/dchha62.mp3", audioType: "audio/mpeg", sizeBytes: 1, durationSeconds: 16091, imageUrl: "https://img.example/ep.jpg" },
      { guid: "https://cdn.example/x.mp3", title: "No guid", description: null, publishedAt: null, audioUrl: "https://cdn.example/x.mp3", audioType: "audio/mpeg", sizeBytes: null, durationSeconds: 3723, imageUrl: null },
    ]);
  });
  it("is nothing for a document with no channel", () => {
    expect(parseFeed("<html><body>Not a feed</body></html>")).toBeNull();
  });
  it("turns HTML into text, and reads lengths", () => {
    expect(htmlToText("<ul><li>One</li><li>Two</li></ul>Line<br/>Next &nbsp;space")).toBe("• One\n• Two\nLine\nNext space");
    expect(htmlToText("x".repeat(50), 10)).toBe("xxxxxxxxx…");
    expect([parseDuration("1:02:03"), parseDuration("62:03"), parseDuration("90"), parseDuration("soon")]).toEqual([3723, 3723, 90, null]);
  });
});

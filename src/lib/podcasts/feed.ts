/**
 * Reading a podcast's RSS feed: the show's own details and its episodes (title, date, audio, length, description). Pure: takes the
 * feed's text. Uses the small XML reader the eBooks use (no DTDs or entity tricks, size and depth capped); namespace prefixes are
 * dropped, so <itunes:image> is "image" and <content:encoded> is "encoded".
 */
import { decodeEntities, findAll, parseXml, textOf, type XmlNode } from "@/lib/ebooks/xml";

export interface FeedEpisode {
  /** The item's guid, else its audio address: what ties an episode to the feed from one reading to the next. */
  guid: string;
  title: string;
  description: string | null;
  publishedAt: Date | null;
  audioUrl: string | null;
  audioType: string | null;
  /** The audio's size as the feed states it (enclosure length), when it does. */
  sizeBytes: number | null;
  durationSeconds: number | null;
  imageUrl: string | null;
}

export interface ParsedFeed {
  title: string | null;
  author: string | null;
  description: string | null;
  imageUrl: string | null;
  websiteUrl: string | null;
  episodes: FeedEpisode[];
}

const MAX_DESCRIPTION = 4000;

/** HTML (as feeds put in descriptions) to plain text: paragraphs and line breaks kept as new lines, every tag dropped. */
export function htmlToText(html: string | null | undefined, max = MAX_DESCRIPTION): string | null {
  if (!html) return null;
  const text = decodeEntities(
    html
      .replace(/<\s*(br|\/p|\/div|\/li|\/h[1-6])\s*\/?>/gi, "\n")
      .replace(/<\s*li[^>]*>/gi, "• ")
      .replace(/<[^>]*>/g, "")
  )
    .replace(/&nbsp;/g, " ")
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** "1:02:03", "62:03", "3723" (seconds) to seconds; null for anything else. */
export function parseDuration(text: string): number | null {
  const t = text.trim();
  if (/^\d+$/.test(t)) return Number(t) || null;
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(t);
  if (!m) return null;
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) || null;
}

const child = (node: XmlNode, name: string) => node.children.find((c) => c.name === name);
const childText = (node: XmlNode, name: string) => {
  const t = textOf(child(node, name));
  return t || null;
};
const httpUrl = (s: string | null | undefined) => (s && /^https?:\/\//i.test(s.trim()) ? s.trim() : null);

/** The picture a channel or item names: <itunes:image href>, else <image><url>. */
function imageOf(node: XmlNode): string | null {
  for (const c of node.children) {
    if (c.name !== "image") continue;
    const url = httpUrl(c.attrs.href) ?? httpUrl(textOf(child(c, "url")));
    if (url) return url;
  }
  return null;
}

export function parseFeed(xml: string): ParsedFeed | null {
  const channel = findAll(parseXml(xml), "channel")[0];
  if (!channel) return null;
  const episodes: FeedEpisode[] = [];
  for (const item of channel.children.filter((c) => c.name === "item")) {
    const enclosure = child(item, "enclosure");
    const audioUrl = httpUrl(enclosure?.attrs.url);
    const title = childText(item, "title");
    if (!title && !audioUrl) continue;
    const guid = childText(item, "guid") ?? audioUrl ?? title!;
    const date = childText(item, "pubdate");
    const published = date ? new Date(date) : null;
    const body = child(item, "encoded")?.text || child(item, "description")?.text || child(item, "summary")?.text || null;
    episodes.push({
      guid,
      title: title ?? guid,
      description: htmlToText(body),
      publishedAt: published && !Number.isNaN(published.getTime()) ? published : null,
      audioUrl,
      audioType: enclosure?.attrs.type ?? null,
      sizeBytes: Number(enclosure?.attrs.length) > 0 ? Number(enclosure!.attrs.length) : null,
      durationSeconds: parseDuration(childText(item, "duration") ?? ""),
      imageUrl: imageOf(item),
    });
  }
  return {
    title: childText(channel, "title"),
    author: childText(channel, "author"),
    description: htmlToText(child(channel, "description")?.text || child(channel, "summary")?.text || null),
    imageUrl: imageOf(channel),
    websiteUrl: httpUrl(childText(channel, "link")),
    episodes,
  };
}

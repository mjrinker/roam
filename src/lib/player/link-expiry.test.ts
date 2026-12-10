import { describe, expect, it } from "vitest";
import { createLinkExpiry, LINK_EXPIRY_MARGIN_MS, LINK_MIN_AGE_MS } from "./link-expiry";

const manifest = (expiresAt: number, urls: string[]) => ({ expiresAt: new Date(expiresAt).toISOString(), segments: urls.map((url) => ({ url })) });
const HOUR = 3_600_000;

describe("knowing when a paused video's link has run out", () => {
  it("is fine until a minute before the link's end, then run out", () => {
    const links = createLinkExpiry("https://roam.example/s/1/watch/title/x");
    links.note(manifest(HOUR, ["https://dl.box.com/a", "https://dl.box.com/b"]), 0);
    expect(links.expired("https://dl.box.com/a", HOUR - LINK_EXPIRY_MARGIN_MS - 1)).toBe(false);
    expect(links.expired("https://dl.box.com/b", HOUR - LINK_EXPIRY_MARGIN_MS + 1)).toBe(true);
    expect(links.expired("https://dl.box.com/a", 2 * HOUR)).toBe(true);
  });
  it("never calls a link just handed out run out, however short its stated life (no reloading over and over)", () => {
    const links = createLinkExpiry("https://roam.example/");
    links.note(manifest(60_000, ["https://dl.box.com/a"]), 0); // a provider that gave no lifetime: a minute
    expect(links.expired("https://dl.box.com/a", 1_000)).toBe(false);
    expect(links.expired("https://dl.box.com/a", LINK_MIN_AGE_MS - 1)).toBe(false);
    expect(links.expired("https://dl.box.com/a", LINK_MIN_AGE_MS)).toBe(true); // it sat paused past its end
  });
  it("counts a cached link handed out again from when it was first given", () => {
    const links = createLinkExpiry("https://roam.example/");
    links.note(manifest(HOUR, ["https://dl.box.com/a"]), 0);
    links.note(manifest(HOUR, ["https://dl.box.com/a"]), HOUR - 30_000);
    expect(links.expired("https://dl.box.com/a", HOUR - 20_000)).toBe(true);
  });
  it("matches a link given relative to the page with the full address the element reports", () => {
    const links = createLinkExpiry("https://roam.example/s/1/watch/title/x");
    links.note(manifest(1_000, ["/api/stream/abc"]), 0);
    expect(links.expired("https://roam.example/api/stream/abc", HOUR)).toBe(true);
  });
  it("treats a link with a start time added (#t=) as the same link", () => {
    const links = createLinkExpiry("https://roam.example/");
    links.note(manifest(1_000, ["https://dl.box.com/a?x=1"]), 0);
    expect(links.expired("https://dl.box.com/a?x=1#t=600.000", HOUR)).toBe(true);
  });
  it("knows a newer manifest's links last longer", () => {
    const links = createLinkExpiry("https://roam.example/");
    links.note(manifest(1_000, ["https://dl.box.com/a"]), 0);
    links.note(manifest(10 * HOUR, ["https://dl.box.com/a2"]), 0);
    expect([links.expired("https://dl.box.com/a", HOUR), links.expired("https://dl.box.com/a2", HOUR)]).toEqual([true, false]);
  });
  it("never calls a file on this device, or an address it was never told about, run out", () => {
    const links = createLinkExpiry("https://roam.example/");
    links.note(manifest(1_000, ["blob:https://roam.example/123"]), 0);
    expect(links.expired("blob:https://roam.example/123", HOUR)).toBe(false);
    expect(links.expired("https://elsewhere/x", HOUR)).toBe(false);
    expect(links.expired("", HOUR)).toBe(false);
  });
});

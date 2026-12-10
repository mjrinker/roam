import { describe, expect, it } from "vitest";
import { createLinkExpiry, LINK_EXPIRY_MARGIN_MS } from "./link-expiry";

const manifest = (expiresAt: number, urls: string[]) => ({ expiresAt: new Date(expiresAt).toISOString(), segments: urls.map((url) => ({ url })) });

describe("knowing when a paused video's link has run out", () => {
  it("is fine until a minute before the link's end, then run out", () => {
    const links = createLinkExpiry("https://roam.example/s/1/watch/title/x");
    links.note(manifest(1_000_000, ["https://dl.box.com/a", "https://dl.box.com/b"]));
    expect(links.expired("https://dl.box.com/a", 1_000_000 - LINK_EXPIRY_MARGIN_MS - 1)).toBe(false);
    expect(links.expired("https://dl.box.com/b", 1_000_000 - LINK_EXPIRY_MARGIN_MS + 1)).toBe(true);
    expect(links.expired("https://dl.box.com/a", 2_000_000)).toBe(true);
  });
  it("matches a link given relative to the page with the full address the element reports", () => {
    const links = createLinkExpiry("https://roam.example/s/1/watch/title/x");
    links.note(manifest(1_000, ["/api/stream/abc"]));
    expect(links.expired("https://roam.example/api/stream/abc", 5_000)).toBe(true);
  });
  it("treats a link with a start time added (#t=) as the same link", () => {
    const links = createLinkExpiry("https://roam.example/");
    links.note(manifest(1_000, ["https://dl.box.com/a?x=1"]));
    expect(links.expired("https://dl.box.com/a?x=1#t=600.000", 5_000)).toBe(true);
  });
  it("knows a newer manifest's links last longer", () => {
    const links = createLinkExpiry("https://roam.example/");
    links.note(manifest(1_000, ["https://dl.box.com/a"]));
    links.note(manifest(10_000_000, ["https://dl.box.com/a2"]));
    expect([links.expired("https://dl.box.com/a", 5_000), links.expired("https://dl.box.com/a2", 5_000)]).toEqual([true, false]);
  });
  it("never calls a file on this device, or an address it was never told about, run out", () => {
    const links = createLinkExpiry("https://roam.example/");
    links.note(manifest(1_000, ["blob:https://roam.example/123"]));
    expect(links.expired("blob:https://roam.example/123", 5_000)).toBe(false);
    expect(links.expired("https://elsewhere/x", 5_000)).toBe(false);
    expect(links.expired("", 5_000)).toBe(false);
  });
});

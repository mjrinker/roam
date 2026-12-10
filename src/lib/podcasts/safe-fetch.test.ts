import { describe, expect, it } from "vitest";
import { assertPublicUrl, fetchPublicText, isPrivateAddress, UnsafeAddressError } from "./safe-fetch";

const publicDns = async () => ["93.184.216.34"];

describe("reading a feed only from the public internet", () => {
  it("knows private and reserved addresses", () => {
    for (const ip of ["10.1.2.3", "127.0.0.1", "169.254.169.254", "172.16.0.1", "192.168.1.1", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1"]) expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ["93.184.216.34", "8.8.8.8", "2606:4700::1111", "172.32.0.1"]) expect(isPrivateAddress(ip), ip).toBe(false);
  });
  it("refuses other schemes, odd ports, credentials, local names, and names that resolve privately", async () => {
    for (const url of ["file:///etc/passwd", "ftp://x.example/feed", "https://x.example:8443/feed", "https://u:p@x.example/feed", "http://localhost/feed", "http://printer.local/x", "http://169.254.169.254/latest", "not a url"]) {
      await expect(assertPublicUrl(url, publicDns), url).rejects.toBeInstanceOf(UnsafeAddressError);
    }
    await expect(assertPublicUrl("https://sneaky.example/feed", async () => ["93.184.216.34", "10.0.0.5"])).rejects.toBeInstanceOf(UnsafeAddressError);
    expect((await assertPublicUrl("https://feeds.example/show.xml", publicDns)).host).toBe("feeds.example");
  });
  it("follows redirects only to public addresses, and caps the size", async () => {
    const hops: string[] = [];
    const fake = (async (url: string) => {
      hops.push(url);
      if (url.endsWith("/old")) return new Response(null, { status: 301, headers: { location: "/new" } });
      if (url.endsWith("/inside")) return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/admin" } });
      return new Response("<rss/>");
    }) as typeof fetch;
    expect(await fetchPublicText("https://feeds.example/old", { fetch: fake, resolve: publicDns })).toEqual({ text: "<rss/>", finalUrl: "https://feeds.example/new" });
    await expect(fetchPublicText("https://feeds.example/inside", { fetch: fake, resolve: publicDns })).rejects.toBeInstanceOf(UnsafeAddressError);
    const big = (async () => new Response("x".repeat(100))) as typeof fetch;
    await expect(fetchPublicText("https://feeds.example/big", { fetch: big, resolve: publicDns, maxBytes: 50 })).rejects.toThrow("too large");
  });
});

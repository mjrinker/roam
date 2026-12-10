/**
 * Fetching a podcast feed from an address the server didn't choose (the directory's, or one an admin pasted) without letting it reach
 * the server's own network: only http(s) on the usual ports, never a name that resolves to a private, loopback, link-local or other
 * reserved address, every redirect checked the same way, a time limit and a size cap.
 *
 * (The address is resolved once to check it and again by fetch; a name that changes answers in between could still slip through. The
 * check is about honest mistakes and casual misuse by a server's own admins, who are the only ones who can add a feed.)
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 15_000;
export const MAX_FEED_BYTES = 8 * 1024 * 1024;

export class UnsafeAddressError extends Error {}

/** True for an IPv4 or IPv6 address that is not on the public internet. */
export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224
    );
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith("::ffff:")) return isPrivateAddress(v6.slice(7));
  return v6 === "::" || v6 === "::1" || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) || v6.startsWith("ff") || v6.startsWith("64:ff9b:") || v6.startsWith("2001:db8");
}

type Resolve = (host: string) => Promise<string[]>;
const resolveAll: Resolve = async (host) => (await lookup(host, { all: true })).map((a) => a.address);

/** Throws unless the address is http(s) on a usual port and every address its host resolves to is public. */
export async function assertPublicUrl(raw: string, resolve: Resolve = resolveAll): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeAddressError("That isn't a web address.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new UnsafeAddressError("Only http and https addresses can be read.");
  if (url.port && url.port !== "80" && url.port !== "443") throw new UnsafeAddressError("Only the usual web ports can be read.");
  if (url.username || url.password) throw new UnsafeAddressError("Addresses with a user name or password can't be read.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) throw new UnsafeAddressError("That address is not on the internet.");
  const addresses = isIP(host) ? [host] : await resolve(host).catch(() => {
    throw new UnsafeAddressError(`${host} couldn't be found.`);
  });
  if (addresses.length === 0 || addresses.some(isPrivateAddress)) throw new UnsafeAddressError("That address is not on the internet.");
  return url;
}

/** Reads a public address as text (following checked redirects), up to MAX_FEED_BYTES. Throws on any failure, with a short reason. */
export async function fetchPublicText(raw: string, opts: { fetch?: typeof fetch; resolve?: Resolve; maxBytes?: number } = {}): Promise<{ text: string; finalUrl: string }> {
  const doFetch = opts.fetch ?? fetch;
  const maxBytes = opts.maxBytes ?? MAX_FEED_BYTES;
  let current = raw;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const url = await assertPublicUrl(current, opts.resolve);
    const res = await doFetch(url.href, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS), headers: { Accept: "application/rss+xml, application/xml, text/xml, */*" } });
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get("location");
      if (!next) throw new Error(`HTTP ${res.status} with nowhere to go`);
      current = new URL(next, url).href;
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const declared = Number(res.headers.get("content-length") ?? 0);
    if (declared > maxBytes) throw new Error("The feed is too large.");
    const reader = res.body?.getReader();
    if (!reader) return { text: await res.text(), finalUrl: url.href };
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error("The feed is too large.");
      }
      chunks.push(value);
    }
    return { text: new TextDecoder("utf-8").decode(Buffer.concat(chunks)), finalUrl: url.href };
  }
  throw new Error("Too many redirects.");
}

import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

/**
 * Fetching a client's metadata document.
 *
 * An application may identify itself with an https URL where it publishes
 * its own name and redirect addresses. To read it, THIS SERVER makes a
 * request to an address chosen by a stranger. That is a classic way to make
 * a server attack its own network ("server-side request forgery"), so the
 * fetch is fenced in:
 *   - https only, a real host name, no credentials in the URL;
 *   - the name must resolve only to public addresses;
 *   - redirects are refused, the wait is short, the body is small.
 */

const PRIVATE = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
] as const) {
  PRIVATE.addSubnet(net, bits, "ipv4");
}
for (const [net, bits] of [
  ["::", 127], // unspecified and loopback
  ["64:ff9b::", 96], // NAT64: reaches IPv4 addresses
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link local
  ["ff00::", 8], // multicast
] as const) {
  PRIVATE.addSubnet(net, bits, "ipv6");
}

/** True for an address on the public internet. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !PRIVATE.check(address, "ipv4");
  if (family === 6) {
    // An IPv4 address dressed as IPv6 (::ffff:10.0.0.1) is judged as the IPv4 address it is.
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    if (mapped) return isPublicAddress(mapped[1]!);
    if (/^::ffff:/i.test(address)) return false;
    return !PRIVATE.check(address, "ipv6");
  }
  return false;
}

/**
 * Is this string usable as a client id that points at a metadata document?
 * https, a host name (not an address), a path that is not just "/", and nothing hidden in it.
 */
export function isClientDocumentUrl(value: string): boolean {
  if (value.length > 500) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  return (
    url.protocol === "https:" &&
    url.username === "" &&
    url.password === "" &&
    url.hash === "" &&
    url.pathname !== "/" &&
    !url.pathname.split("/").some((part) => part === "." || part === "..") &&
    isIP(host) === 0 &&
    host.includes(".") &&
    !/(^|\.)(localhost|local|internal|lan|home|test|invalid)$/i.test(host)
  );
}

export type ClientDocumentFetcher = (url: string) => Promise<unknown>;

const MAX_DOCUMENT_BYTES = 64 * 1024;
const FETCH_TIMEOUT_MS = 4000;

type Resolver = (hostname: string) => Promise<Array<{ address: string }>>;

/** Fetches and parses a client metadata document, or throws. `resolve` and `fetcher` are replaceable for tests. */
export async function fetchClientDocument(
  url: string,
  resolve: Resolver = (hostname) => lookup(hostname, { all: true }),
  fetcher: typeof fetch = fetch,
): Promise<unknown> {
  if (!isClientDocumentUrl(url)) throw new Error("not a client metadata URL");
  const addresses = await resolve(new URL(url).hostname);
  if (addresses.length === 0 || !addresses.every((a) => isPublicAddress(a.address))) {
    throw new Error("the host does not resolve to a public address");
  }

  const response = await fetcher(url, {
    redirect: "error",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { Accept: "application/json" },
  });
  if (!response.ok) throw new Error(`the document answered HTTP ${response.status}`);
  if (Number(response.headers.get("content-length") ?? 0) > MAX_DOCUMENT_BYTES) throw new Error("document too large");

  // Read with a ceiling: a Content-Length header is a promise, not a guarantee.
  const reader = response.body?.getReader();
  if (!reader) throw new Error("empty document");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_DOCUMENT_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new Error("document too large");
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

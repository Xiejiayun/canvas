import { lookup } from "node:dns/promises";
import { request as requestHttp, type IncomingHttpHeaders } from "node:http";
import { request as requestHttps, type RequestOptions } from "node:https";
import { BlockList, isIP } from "node:net";

export type ResearchUrlImportErrorCode =
  | "invalid_url"
  | "forbidden_address"
  | "fetch_failed"
  | "unsupported_content"
  | "response_too_large";

export class ResearchUrlImportError extends Error {
  constructor(readonly code: ResearchUrlImportErrorCode, message: string) {
    super(message);
    this.name = "ResearchUrlImportError";
  }
}

export interface ResearchWebPageImport {
  requestedUrl: string;
  resolvedUrl: string;
  title: string;
  bytes: Uint8Array;
  searchText: string;
}

export interface ResearchUrlImporter {
  importWebPage(url: string): Promise<ResearchWebPageImport>;
}

export interface PublicTextFetchResult {
  requestedUrl: string;
  resolvedUrl: string;
  mediaType: string;
  bytes: Uint8Array;
  text: string;
}

export interface PublicTextFetcher {
  fetchText(url: string, allowedMediaTypes: readonly string[]): Promise<PublicTextFetchResult>;
}

export interface ResolvedPublicAddress {
  address: string;
  family: 4 | 6;
}

export interface PinnedHttpResponse {
  statusCode: number;
  headers: IncomingHttpHeaders;
  bytes: Uint8Array;
}

export interface ResearchUrlImporterOptions {
  resolve?: (hostname: string) => Promise<ResolvedPublicAddress[]>;
  request?: (url: URL, address: ResolvedPublicAddress, signal: AbortSignal) => Promise<PinnedHttpResponse>;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
}

const blockedIpv4 = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blockedIpv4.addSubnet(network, prefix, "ipv4");
const blockedIpv6 = new BlockList();
for (const [network, prefix] of [
  ["::", 128], ["::1", 128], ["::ffff:0:0", 96], ["64:ff9b::", 96], ["64:ff9b:1::", 48],
  ["100::", 64], ["2001::", 23], ["2001:db8::", 32], ["2002::", 16],
  ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
] as const) blockedIpv6.addSubnet(network, prefix, "ipv6");

function fail(code: ResearchUrlImportErrorCode, message: string): never {
  throw new ResearchUrlImportError(code, message);
}

function canonicalUrl(value: string, base?: URL): URL {
  let url: URL;
  try {
    url = base === undefined ? new URL(value) : new URL(value, base);
  } catch {
    return fail("invalid_url", "Web Page URL must be absolute HTTP(S)");
  }
  url.hash = "";
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username !== "" || url.password !== "") {
    fail("invalid_url", "Web Page URL must be HTTP(S) without credentials");
  }
  if ((url.protocol === "http:" && url.port !== "" && url.port !== "80") || (url.protocol === "https:" && url.port !== "" && url.port !== "443")) {
    fail("forbidden_address", "Web Page URL must use the standard HTTP(S) port");
  }
  if (url.toString().length > 2_048) fail("invalid_url", "Web Page URL exceeds 2048 characters");
  return url;
}

function lookupHostname(url: URL): string {
  return url.hostname.startsWith("[") && url.hostname.endsWith("]")
    ? url.hostname.slice(1, -1)
    : url.hostname;
}

export function isPublicResearchAddress(address: string, family = isIP(address)): boolean {
  if (family !== 4 && family !== 6) return false;
  return family === 4
    ? !blockedIpv4.check(address, "ipv4")
    : !blockedIpv6.check(address, "ipv6");
}

async function defaultResolve(hostname: string): Promise<ResolvedPublicAddress[]> {
  const results = await lookup(hostname, { all: true, verbatim: true });
  return results.flatMap((result) => result.family === 4 || result.family === 6
    ? [{ address: result.address, family: result.family }]
    : []);
}

async function defaultRequest(url: URL, address: ResolvedPublicAddress, signal: AbortSignal, maxBytes: number): Promise<PinnedHttpResponse> {
  return new Promise((resolve, reject) => {
    const options: RequestOptions = {
      protocol: url.protocol,
      hostname: address.address,
      family: address.family,
      port: url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port),
      path: `${url.pathname}${url.search}`,
      method: "GET",
      ...(isIP(lookupHostname(url)) === 0 ? { servername: lookupHostname(url) } : {}),
      signal,
      headers: {
        host: url.host,
        accept: "text/html,application/xhtml+xml,application/json,text/xml,application/xml,text/plain",
        "accept-encoding": "identity",
        "user-agent": "SocietasResearchImporter/1.0",
      },
    };
    const onResponse = (response: import("node:http").IncomingMessage) => {
      const declaredLength = Number(response.headers["content-length"] ?? 0);
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        response.destroy();
        reject(new ResearchUrlImportError("response_too_large", "Web Page response exceeds the byte limit"));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.byteLength;
        if (size > maxBytes) {
          response.destroy(new ResearchUrlImportError("response_too_large", "Web Page response exceeds the byte limit"));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => resolve({
        statusCode: response.statusCode ?? 0,
        headers: response.headers,
        bytes: new Uint8Array(Buffer.concat(chunks)),
      }));
      response.on("error", reject);
    };
    const request = url.protocol === "https:" ? requestHttps(options, onResponse) : requestHttp(options, onResponse);
    request.on("error", reject);
    request.end();
  });
}

function header(headers: IncomingHttpHeaders, name: string): string | undefined {
  const value = headers[name];
  return Array.isArray(value) ? value[0] : value;
}

function decodeEntities(value: string): string {
  const named: Record<string, string> = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: "\"" };
  return value.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/giu, (match, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const codePoint = Number.parseInt(entity.slice(2), 16);
      return Number.isSafeInteger(codePoint) && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : match;
    }
    if (entity.startsWith("#")) {
      const codePoint = Number.parseInt(entity.slice(1), 10);
      return Number.isSafeInteger(codePoint) && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : match;
    }
    return named[entity.toLowerCase()] ?? match;
  });
}

export function extractWebPageText(html: string, fallbackTitle: string): { title: string; text: string } {
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/iu.exec(html);
  const normalizedTitle = decodeEntities((titleMatch?.[1] ?? fallbackTitle).replace(/<[^>]*>/gu, " ")).replace(/\s+/gu, " ").trim();
  const withoutHidden = html
    .replace(/<!--[\s\S]*?-->/gu, " ")
    .replace(/<(script|style|noscript|template|svg)\b[^>]*>[\s\S]*?<\/\1>/giu, " ")
    .replace(/<(br|hr|p|div|li|tr|h[1-6]|section|article|header|footer|main|aside)\b[^>]*>/giu, "\n")
    .replace(/<[^>]+>/gu, " ");
  const text = decodeEntities(withoutHidden)
    .split(/\r?\n/gu)
    .map((line) => line.replace(/[\t ]+/gu, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n")
    .trim();
  if (text.length === 0) fail("unsupported_content", "Web Page contains no extractable text");
  return { title: (normalizedTitle || fallbackTitle).slice(0, 120), text };
}

export class SafeHttpResearchUrlImporter implements ResearchUrlImporter, PublicTextFetcher {
  readonly #resolve: NonNullable<ResearchUrlImporterOptions["resolve"]>;
  readonly #request: NonNullable<ResearchUrlImporterOptions["request"]>;
  readonly #timeoutMs: number;
  readonly #maxBytes: number;
  readonly #maxRedirects: number;

  constructor(options: ResearchUrlImporterOptions = {}) {
    this.#resolve = options.resolve ?? defaultResolve;
    this.#maxBytes = options.maxBytes ?? 5 * 1_024 * 1_024;
    this.#request = options.request ?? ((url, address, signal) => defaultRequest(url, address, signal, this.#maxBytes));
    this.#timeoutMs = options.timeoutMs ?? 15_000;
    this.#maxRedirects = options.maxRedirects ?? 5;
  }

  async importWebPage(value: string): Promise<ResearchWebPageImport> {
    const fetched = await this.fetchText(value, ["text/html", "application/xhtml+xml"]);
    const resolved = new URL(fetched.resolvedUrl);
    const extracted = extractWebPageText(fetched.text, lookupHostname(resolved));
    return {
      requestedUrl: fetched.requestedUrl,
      resolvedUrl: fetched.resolvedUrl,
      title: extracted.title,
      bytes: fetched.bytes,
      searchText: extracted.text,
    };
  }

  async fetchText(value: string, allowedMediaTypes: readonly string[]): Promise<PublicTextFetchResult> {
    const requested = canonicalUrl(value);
    let current = requested;
    for (let redirects = 0; redirects <= this.#maxRedirects; redirects += 1) {
      let addresses: ResolvedPublicAddress[];
      try {
        addresses = await this.#resolve(lookupHostname(current));
      } catch (error) {
        throw new ResearchUrlImportError("fetch_failed", `Web Page DNS lookup failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (addresses.length === 0 || addresses.some((address) => !isPublicResearchAddress(address.address, address.family))) {
        fail("forbidden_address", "Web Page host must resolve only to public Internet addresses");
      }
      let response: PinnedHttpResponse;
      try {
        response = await this.#request(current, addresses[0]!, AbortSignal.timeout(this.#timeoutMs));
      } catch (error) {
        if (error instanceof ResearchUrlImportError) throw error;
        throw new ResearchUrlImportError("fetch_failed", `Web Page request failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (response.bytes.byteLength > this.#maxBytes) fail("response_too_large", "Web Page response exceeds the byte limit");
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        if (redirects === this.#maxRedirects) fail("fetch_failed", "Web Page exceeded the redirect limit");
        const location = header(response.headers, "location");
        if (location === undefined) fail("fetch_failed", "Web Page redirect omitted Location");
        const next = canonicalUrl(location, current);
        if (current.protocol === "https:" && next.protocol !== "https:") fail("forbidden_address", "Web Page redirects cannot downgrade HTTPS");
        current = next;
        continue;
      }
      if (response.statusCode < 200 || response.statusCode >= 300) fail("fetch_failed", `Web Page returned HTTP ${response.statusCode}`);
      const contentType = (header(response.headers, "content-type") ?? "").toLowerCase();
      const mediaType = contentType.split(";", 1)[0]?.trim();
      if (mediaType === undefined || !allowedMediaTypes.includes(mediaType)) fail("unsupported_content", "Web Page returned an unsupported media type");
      const charset = /charset\s*=\s*([^;\s]+)/iu.exec(contentType)?.[1]?.replace(/["']/gu, "").toLowerCase();
      if (charset !== undefined && charset !== "utf-8" && charset !== "utf8") fail("unsupported_content", "Web Page must use UTF-8");
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(response.bytes);
      } catch {
        return fail("unsupported_content", "Web Page bytes are not valid UTF-8");
      }
      return {
        requestedUrl: requested.toString(),
        resolvedUrl: current.toString(),
        mediaType,
        bytes: new Uint8Array(response.bytes),
        text,
      };
    }
    return fail("fetch_failed", "Web Page exceeded the redirect limit");
  }
}

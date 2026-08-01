import { lookup } from "node:dns/promises";
import { createServer as createHttpServer, type IncomingMessage, type Server as HttpServer } from "node:http";
import { isIP } from "node:net";
import { connect } from "node:net";

import { browserHostnameAllowed } from "@societas/browser-protocol";

export class BrowserNetworkPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrowserNetworkPolicyError";
  }
}

function publicIpv4(address: string): boolean {
  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return false;
  const [a, b, c] = octets as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && (b === 168 || (b === 0 && c === 0) || (b === 0 && c === 2))) return false;
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

function publicIpv6(address: string): boolean {
  const normalized = address.toLowerCase().split("%", 1)[0]!;
  const mapped = normalized.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/u)?.[1];
  if (mapped !== undefined) return publicIpv4(mapped);
  if (normalized === "::" || normalized === "::1" || normalized.startsWith("2001:db8:")) return false;
  const first = Number.parseInt(normalized.split(":", 1)[0] || "0", 16);
  return first >= 0x2000 && first <= 0x3fff;
}

export function isPublicBrowserAddress(address: string): boolean {
  const version = isIP(address);
  return version === 4 ? publicIpv4(address) : version === 6 ? publicIpv6(address) : false;
}

export interface BrowserNetworkPolicy {
  allowedDomains: readonly string[];
  allowPrivateNetwork: boolean;
}

async function allowedAddress(hostname: string, policy: BrowserNetworkPolicy): Promise<string> {
  const host = hostname.toLowerCase().replace(/\.$/u, "");
  if (!browserHostnameAllowed(host, policy.allowedDomains)) {
    throw new BrowserNetworkPolicyError(`Host ${host} is outside the Browser domain allowlist.`);
  }
  const addresses = await lookup(host, { all: true, verbatim: true });
  if (addresses.length === 0) throw new BrowserNetworkPolicyError(`Host ${host} did not resolve.`);
  if (!policy.allowPrivateNetwork && addresses.some((entry) => !isPublicBrowserAddress(entry.address))) {
    throw new BrowserNetworkPolicyError(`Host ${host} resolved to a non-public address.`);
  }
  return addresses[0]!.address;
}

function authority(request: IncomingMessage): { hostname: string; port: number } {
  let parsed: URL;
  try {
    parsed = new URL(`https://${request.url ?? ""}`);
  } catch {
    throw new BrowserNetworkPolicyError("Proxy CONNECT authority is invalid.");
  }
  const port = parsed.port.length === 0 ? 443 : Number(parsed.port);
  if (port !== 443) throw new BrowserNetworkPolicyError("Browser proxy permits HTTPS port 443 only.");
  return { hostname: parsed.hostname, port };
}

function reject(socket: import("node:stream").Duplex, status: number, message: string): void {
  socket.end(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

export interface ControlledBrowserProxy {
  url: string;
  close(): Promise<void>;
}

export async function createControlledBrowserProxy(
  policy: BrowserNetworkPolicy,
  onBlocked: (detail: string) => void,
): Promise<ControlledBrowserProxy> {
  const server: HttpServer = createHttpServer((_request, response) => {
    onBlocked("Plain HTTP traffic was blocked.");
    response.writeHead(403).end();
  });
  server.on("connect", (request, browserSocket, head) => {
    void (async () => {
      try {
        const target = authority(request);
        const address = await allowedAddress(target.hostname, policy);
        const upstream = connect({ host: address, port: target.port });
        upstream.once("connect", () => {
          browserSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
          if (head.length > 0) upstream.write(head);
          upstream.pipe(browserSocket);
          browserSocket.pipe(upstream);
        });
        upstream.once("error", () => reject(browserSocket, 502, "Bad Gateway"));
        browserSocket.once("error", () => upstream.destroy());
      } catch (error) {
        const detail = error instanceof Error ? error.message : "Browser network policy rejected the request.";
        onBlocked(detail);
        reject(browserSocket, 403, "Forbidden");
      }
    })();
  });
  await new Promise<void>((resolve, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Browser proxy did not bind a TCP port.");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, rejectClose) => server.close((error) => error === undefined ? resolve() : rejectClose(error))),
  };
}

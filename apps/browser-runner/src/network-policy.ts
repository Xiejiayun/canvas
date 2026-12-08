import { lookup } from "node:dns/promises";
import { createServer as createHttpServer, type IncomingMessage, type Server as HttpServer } from "node:http";
import { BlockList, connect, isIP, type Socket } from "node:net";
import type { Duplex } from "node:stream";

import { browserHostnameAllowed } from "@societas/browser-protocol";

export class BrowserNetworkPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrowserNetworkPolicyError";
  }
}

const UPSTREAM_CONNECT_TIMEOUT_MS = 10_000;
const UPSTREAM_IDLE_TIMEOUT_MS = 60_000;

const BLOCKED_IPV6 = new BlockList();
for (const [network, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["::ffff:0:0", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) BLOCKED_IPV6.addSubnet(network, prefix, "ipv6");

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
  if (BLOCKED_IPV6.check(normalized, "ipv6")) return false;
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

function reject(socket: Duplex, status: number, message: string): void {
  if (socket.destroyed || socket.writableEnded) return;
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
  const openSockets = new Set<Duplex>();
  let closed = false;

  const trackSocket = (socket: Duplex): void => {
    openSockets.add(socket);
    const untrack = () => { openSockets.delete(socket); };
    socket.once("close", untrack);
  };

  const server: HttpServer = createHttpServer((_request, response) => {
    onBlocked("Plain HTTP traffic was blocked.");
    response.writeHead(403).end();
  });
  server.on("connect", (request, browserSocket, head) => {
    if (closed) {
      browserSocket.destroy();
      return;
    }
    trackSocket(browserSocket);
    void (async () => {
      let upstream: Socket | undefined;
      try {
        const target = authority(request);
        const address = await allowedAddress(target.hostname, policy);
        if (closed || browserSocket.destroyed) {
          browserSocket.destroy();
          return;
        }
        upstream = connect({ host: address, port: target.port });
        trackSocket(upstream);
        let connected = false;
        const connectTimer = setTimeout(() => {
          if (!connected) {
            upstream?.destroy(new Error("Upstream connect timeout."));
          }
        }, UPSTREAM_CONNECT_TIMEOUT_MS);
        connectTimer.unref();
        const clearConnectTimer = () => clearTimeout(connectTimer);

        upstream.setTimeout(UPSTREAM_IDLE_TIMEOUT_MS, () => {
          upstream?.destroy(new Error("Upstream socket timed out."));
        });
        upstream.once("connect", () => {
          connected = true;
          clearConnectTimer();
          if (closed || browserSocket.destroyed) {
            upstream?.destroy();
            return;
          }
          browserSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
          if (head.length > 0) upstream!.write(head);
          upstream!.pipe(browserSocket);
          browserSocket.pipe(upstream!);
        });
        upstream.once("error", () => {
          clearConnectTimer();
          if (!connected) reject(browserSocket, 502, "Bad Gateway");
          else browserSocket.destroy();
        });
        upstream.once("close", () => {
          clearConnectTimer();
          if (!browserSocket.destroyed) browserSocket.destroy();
        });
        browserSocket.once("error", () => {
          clearConnectTimer();
          upstream?.destroy();
        });
        browserSocket.once("close", () => {
          clearConnectTimer();
          upstream?.destroy();
        });
      } catch (error) {
        const detail = error instanceof Error ? error.message : "Browser network policy rejected the request.";
        onBlocked(detail);
        upstream?.destroy();
        reject(browserSocket, 403, "Forbidden");
      }
    })();
  });
  await new Promise<void>((resolve, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", rejectListen);
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Browser proxy did not bind a TCP port.");
  let closing: Promise<void> | undefined;
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => {
      closed = true;
      closing ??= new Promise<void>((resolve, rejectClose) => {
        for (const socket of openSockets) socket.destroy();
        openSockets.clear();
        server.closeAllConnections?.();
        server.close((error) => error === undefined ? resolve() : rejectClose(error));
      });
      return closing;
    },
  };
}

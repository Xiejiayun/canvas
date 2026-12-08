import { lookup as dnsLookup } from "node:dns";
import type { LookupAddress } from "node:dns";
import { isIP } from "node:net";
import { Agent } from "undici";

import { isPublicResearchAddress } from "./research-url-importer.js";

export type GenerationFetchLookup = (
  hostname: string,
  options: { all?: boolean; family?: number; hints?: number; verbatim?: boolean },
  callback: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
) => void;

export interface GenerationFetchOptions {
  /** When true, reject any socket connection whose resolved IP is non-public (prevents DNS rebinding SSRF). */
  requirePublicAddress?: boolean;
  /** Optional custom DNS lookup hook for testing. */
  lookup?: GenerationFetchLookup;
}

function isAllowedAddress(address: string, family: number, requirePublicAddress: boolean): boolean {
  if (!requirePublicAddress) return true;
  return isPublicResearchAddress(address, family);
}

/** Socket-connect DNS lookup that validates every resolved IP before opening a TCP socket, defeating DNS rebinding TOCTOU. */
export function createPublicPinnedLookup(
  baseLookup: GenerationFetchLookup = dnsLookup as unknown as GenerationFetchLookup,
): GenerationFetchLookup {
  return (hostname, options, callback) => {
    const cleanHost = hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
    const literalFamily = isIP(cleanHost);
    if (literalFamily === 4 || literalFamily === 6) {
      if (!isPublicResearchAddress(cleanHost, literalFamily)) {
        const error = Object.assign(
          new Error("Hosted model endpoints must resolve only to public network addresses."),
          { code: "ERR_SSRF_PRIVATE_ADDRESS" },
        ) as NodeJS.ErrnoException;
        callback(error, "");
        return;
      }
      if (options.all) callback(null, [{ address: cleanHost, family: literalFamily }]);
      else callback(null, cleanHost, literalFamily);
      return;
    }
    baseLookup(cleanHost, { ...options, all: true, verbatim: true }, (err, addresses) => {
      if (err) {
        callback(err, "");
        return;
      }
      const list: LookupAddress[] = Array.isArray(addresses)
        ? addresses
        : typeof addresses === "string"
          ? [{ address: addresses, family: isIP(addresses) }]
          : [];
      if (list.length === 0 || list.some((entry) => !isAllowedAddress(entry.address, entry.family, true))) {
        const error = Object.assign(
          new Error("Hosted model endpoints must resolve only to public network addresses."),
          { code: "ERR_SSRF_PRIVATE_ADDRESS" },
        ) as NodeJS.ErrnoException;
        callback(error, "");
        return;
      }
      if (options.all) callback(null, list);
      else callback(null, list[0]!.address, list[0]!.family);
    });
  };
}

let sharedDefaultDispatcher: Agent | undefined;
let sharedPublicDispatcher: Agent | undefined;

function getSharedGenerationDispatcher(requirePublicAddress: boolean): Agent {
  if (requirePublicAddress) {
    sharedPublicDispatcher ??= new Agent({
      headersTimeout: 0,
      bodyTimeout: 0,
      connect: { lookup: createPublicPinnedLookup() as NonNullable<ConstructorParameters<typeof Agent>[0]>["connect"] extends infer C ? C extends { lookup?: infer L } ? L : never : never },
    });
    return sharedPublicDispatcher;
  }
  sharedDefaultDispatcher ??= new Agent({ headersTimeout: 0, bodyTimeout: 0 });
  return sharedDefaultDispatcher;
}

function assertPublicRequestUrl(input: Parameters<typeof fetch>[0]): void {
  const raw = typeof input === "string"
    ? input
    : input instanceof URL
      ? input.href
      : input.url;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return;
  }
  const cleanHost = parsed.hostname.startsWith("[") && parsed.hostname.endsWith("]")
    ? parsed.hostname.slice(1, -1)
    : parsed.hostname;
  const family = isIP(cleanHost);
  if (family === 4 || family === 6) {
    if (!isPublicResearchAddress(cleanHost, family)) {
      throw Object.assign(
        new Error("Hosted model endpoints must resolve only to public network addresses."),
        { code: "ERR_SSRF_PRIVATE_ADDRESS" },
      );
    }
  }
}

/** Shared pooled dispatcher for model generation requests with optional public-IP connect pinning. */
export function createGenerationFetch(
  fetchImpl: typeof fetch = fetch,
  options: GenerationFetchOptions = {},
): { fetch: typeof fetch; close(): Promise<void> } {
  const requirePublicAddress = options.requirePublicAddress === true;
  const customLookup = options.lookup;
  const ownedDispatcher = customLookup !== undefined
    ? new Agent({
      headersTimeout: 0,
      bodyTimeout: 0,
      connect: {
        lookup: (requirePublicAddress ? createPublicPinnedLookup(customLookup) : customLookup) as NonNullable<ConstructorParameters<typeof Agent>[0]>["connect"] extends infer C ? C extends { lookup?: infer L } ? L : never : never,
      },
    })
    : undefined;
  const dispatcher = ownedDispatcher ?? getSharedGenerationDispatcher(requirePublicAddress);
  return {
    fetch: (input, init) => {
      if (requirePublicAddress) {
        try {
          assertPublicRequestUrl(input);
        } catch (error) {
          return Promise.reject(error);
        }
      }
      // Node's fetch accepts an Undici dispatcher; its ambient types vary with the host's @types/node.
      const request = { ...init, dispatcher } as RequestInit;
      return fetchImpl(input, request);
    },
    close: async () => {
      if (ownedDispatcher !== undefined) await ownedDispatcher.destroy();
    },
  };
}

export async function closeSharedGenerationDispatchers(): Promise<void> {
  const dispatchers = [sharedDefaultDispatcher, sharedPublicDispatcher].filter((item): item is Agent => item !== undefined);
  sharedDefaultDispatcher = undefined;
  sharedPublicDispatcher = undefined;
  await Promise.all(dispatchers.map((item) => item.destroy()));
}

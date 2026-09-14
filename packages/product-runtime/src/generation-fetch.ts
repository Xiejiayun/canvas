import { Agent } from "undici";

/** One generation owns this transport until its response body has been consumed. */
export function createGenerationFetch(fetchImpl: typeof fetch = fetch): { fetch: typeof fetch; close(): Promise<void> } {
  const dispatcher = new Agent({ headersTimeout: 0, bodyTimeout: 0 });
  return {
    fetch: (input, init) => {
      // Node's fetch accepts an Undici dispatcher; its ambient types vary with the host's @types/node.
      const request = { ...init, dispatcher } as RequestInit;
      return fetchImpl(input, request);
    },
    close: async () => { await dispatcher.destroy(); },
  };
}

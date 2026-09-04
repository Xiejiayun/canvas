import { describe, expect, it } from "vitest";

import { createBrowserModelConnectionClient } from "./model-connection-client";

describe("browser model connection client", () => {
  it("keeps anonymous credentials only in memory and sends them to the local test route", async () => {
    const requests: Array<{ input: string; body: unknown }> = [];
    const client = createBrowserModelConnectionClient((async (input, init) => {
      requests.push({ input: String(input), body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ ok: true, models: ["model-1"], message: "Verified" }), { status: 200 });
    }) as typeof fetch, { development: true });
    const draft = {
      protocol: "openai-responses" as const,
      baseUrl: "http://127.0.0.1:18181/v1",
      model: "model-1",
      timeoutMs: 180_000,
      apiKey: "secret",
    };

    await client.testConnection(draft);
    await client.saveSettings(draft);

    expect(requests).toEqual([{
      input: "/api/dev/model-connection/test",
      body: { connection: draft },
    }]);
    expect(await client.getSettings()).toEqual({ ...draft, apiKey: undefined, hasApiKey: true });
    expect(client.generationConnection()).toEqual(draft);
    expect(client.configured()).toBe(true);
    expect(Object.keys(globalThis)).not.toContain("localStorage");
  });
});

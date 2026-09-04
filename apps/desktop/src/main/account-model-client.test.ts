import { describe, expect, it } from "vitest";

import { AccountModelClient } from "./account-model-client";

describe("AccountModelClient", () => {
  it("authenticates account settings and generation without exposing a saved provider key", async () => {
    const calls: Array<{ url: string; authorization: string | null; body?: unknown }> = [];
    const connection = { version: 1, protocol: "openai-responses", baseUrl: "https://models.example.com/v1", model: "model-1", timeoutMs: 180_000, hasApiKey: true, verifiedAt: "2026-09-04T00:00:00.000Z", updatedAt: "2026-09-04T00:00:00.000Z" };
    const client = new AccountModelClient("https://canvas.example.com", async () => "google-access", (async (input, init) => {
      calls.push({ url: String(input), authorization: new Headers(init?.headers).get("authorization"), ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) } : {}) });
      if (String(input).endsWith("/generate")) return new Response(JSON.stringify({ document: { kind: "ui" }, providerId: "account-model-connection" }), { status: 200 });
      return new Response(JSON.stringify({ connection }), { status: 200 });
    }) as typeof fetch);

    expect(await client.getSettings()).toEqual(connection);
    expect(await client.generatePrototype({ intent: "Build a running app", prototypeId: "prototype-1", artifactKind: "mobile" })).toEqual({ document: { kind: "ui" }, providerId: "account-model-connection" });
    expect(calls.every((call) => call.authorization === "Bearer google-access")).toBe(true);
    expect(JSON.stringify(calls)).not.toContain("provider-secret");
  });
});

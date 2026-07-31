import assert from "node:assert/strict";
import { test } from "node:test";

import {
  AerialWorkflowListProvider,
  deterministicWorkflowListProvider,
} from "../src/index.js";

test("deterministic Workflow List structures supplied lines without pretending to search", async () => {
  assert.deepEqual(await deterministicWorkflowListProvider.generate({
    prompt: "- Alpha\n- Beta",
    context: [],
    maxItems: 10,
    signal: new AbortController().signal,
  }), {
    providerId: "deterministic-list-v1",
    mode: "deterministic",
    items: ["Alpha", "Beta"],
  });
  assert.deepEqual((await deterministicWorkflowListProvider.generate({
    prompt: "Turn context into priorities",
    context: ["- Context alpha\n- Context beta"],
    maxItems: 10,
    signal: new AbortController().signal,
  })).items, ["Context alpha", "Context beta"]);
});

test("Aerial Workflow List closes generated items and honors the selected model and bound", async () => {
  const requests: Array<Record<string, unknown>> = [];
  const provider = new AerialWorkflowListProvider({
    baseUrl: "http://aerial.test/v1",
    apiKeyFile: "key.txt",
    model: "gpt-test",
    timeoutMs: 5_000,
    readApiKey: async () => "secret",
    fetchImpl: async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({
        output: [{ content: [{ type: "output_text", text: JSON.stringify({ items: ["Alpha", "Beta"] }) }] }],
      }));
    },
  });
  assert.deepEqual(await provider.generate({
    prompt: "List priorities",
    context: ["Pinned context"],
    maxItems: 2,
    signal: new AbortController().signal,
    modelId: "gpt-route",
  }), { providerId: "aerial-local", mode: "live", items: ["Alpha", "Beta"] });
  assert.equal(requests[0]?.["model"], "gpt-route");
  const schema = (((requests[0]?.["text"] as { format: { schema: { properties: { items: { maxItems: number } } } } }).format).schema);
  assert.equal(schema.properties.items.maxItems, 2);
});

test("Aerial Workflow List rejects undeclared output", async () => {
  const provider = new AerialWorkflowListProvider({
    baseUrl: "http://aerial.test/v1",
    apiKeyFile: "key.txt",
    model: "gpt-test",
    timeoutMs: 5_000,
    readApiKey: async () => "secret",
    fetchImpl: async () => new Response(JSON.stringify({
      output: [{ content: [{ type: "output_text", text: JSON.stringify({ items: ["Alpha"], hidden: true }) }] }],
    })),
  });
  await assert.rejects(provider.generate({
    prompt: "List priorities",
    context: [],
    maxItems: 2,
    signal: new AbortController().signal,
  }), /only items/u);
});

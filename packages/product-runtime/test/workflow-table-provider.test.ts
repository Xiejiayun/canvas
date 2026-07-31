import assert from "node:assert/strict";
import { test } from "node:test";

import {
  AerialWorkflowTableProvider,
  deterministicWorkflowTableProvider,
} from "../src/index.js";

function input(overrides: Partial<Parameters<typeof deterministicWorkflowTableProvider.generate>[0]> = {}) {
  return {
    prompt: "Create a comparison",
    context: ["Alpha\tFast\nBeta\tAccurate"],
    columns: ["Name", "Strength"],
    manualRows: [],
    maxRows: 10,
    webSearch: false,
    signal: new AbortController().signal,
    ...overrides,
  };
}

test("deterministic Workflow Table structures context without claiming Web search", async () => {
  assert.deepEqual(await deterministicWorkflowTableProvider.generate(input()), {
    providerId: "deterministic-table-v1",
    mode: "deterministic",
    webSearchUsed: false,
    columns: ["Name", "Strength"],
    rows: [
      { values: ["Alpha", "Fast"], sourceUrls: [] },
      { values: ["Beta", "Accurate"], sourceUrls: [] },
    ],
    sources: [],
  });
  await assert.rejects(
    deterministicWorkflowTableProvider.generate(input({ webSearch: true })),
    /cannot perform Web search/u,
  );
});

test("Aerial Workflow Table closes structured rows and preserves the routed model", async () => {
  const requests: Array<Record<string, unknown>> = [];
  const provider = new AerialWorkflowTableProvider({
    baseUrl: "http://aerial.test/v1",
    apiKeyFile: "key.txt",
    model: "gpt-test",
    timeoutMs: 5_000,
    readApiKey: async () => "secret",
    fetchImpl: async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({
        output: [{
          type: "message",
          content: [{
            type: "output_text",
            text: JSON.stringify({
              columns: ["Name", "Strength"],
              rows: [{ values: ["Alpha", "Fast"], sourceUrls: [] }],
            }),
          }],
        }],
      }));
    },
  });
  assert.deepEqual(await provider.generate(input({ modelId: "gpt-route" })), {
    providerId: "aerial-local",
    mode: "live",
    webSearchUsed: false,
    columns: ["Name", "Strength"],
    rows: [{ values: ["Alpha", "Fast"], sourceUrls: [] }],
    sources: [],
  });
  assert.equal(requests[0]?.["model"], "gpt-route");
  assert.equal(requests[0]?.["tools"], undefined);
});

test("Aerial Workflow Table requires Web search and binds row citations to returned sources", async () => {
  const requests: Array<Record<string, unknown>> = [];
  const provider = new AerialWorkflowTableProvider({
    baseUrl: "http://aerial.test/v1",
    apiKeyFile: "key.txt",
    model: "gpt-test",
    timeoutMs: 5_000,
    readApiKey: async () => "secret",
    fetchImpl: async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({
        output: [
          {
            type: "web_search_call",
            action: { sources: [{ url: "https://example.com/alpha", title: "Alpha evidence" }] },
          },
          {
            type: "message",
            content: [{
              type: "output_text",
              text: JSON.stringify({
                columns: ["Name", "Strength"],
                rows: [{
                  values: ["Alpha", "Fast"],
                  sourceUrls: ["https://example.com/alpha"],
                }],
              }),
            }],
          },
        ],
      }));
    },
  });
  const result = await provider.generate(input({ webSearch: true }));
  assert.equal(result.webSearchUsed, true);
  assert.deepEqual(result.sources, [{ url: "https://example.com/alpha", title: "Alpha evidence" }]);
  assert.deepEqual(requests[0]?.["tools"], [{ type: "web_search", search_context_size: "low" }]);
  assert.equal(requests[0]?.["tool_choice"], "required");
  assert.deepEqual(requests[0]?.["include"], ["web_search_call.action.sources"]);
});

test("Aerial Workflow Table rejects missing search evidence and invented citations", async () => {
  const response = (search: boolean, sourceUrl: string) => new Response(JSON.stringify({
    output: [
      ...(search ? [{ type: "web_search_call", action: { sources: [] } }] : []),
      {
        type: "message",
        content: [{
          type: "output_text",
          text: JSON.stringify({
            columns: ["Name", "Strength"],
            rows: [{ values: ["Alpha", "Fast"], sourceUrls: sourceUrl.length === 0 ? [] : [sourceUrl] }],
          }),
        }],
      },
    ],
  }));
  let current = response(false, "");
  const provider = new AerialWorkflowTableProvider({
    baseUrl: "http://aerial.test/v1",
    apiKeyFile: "key.txt",
    model: "gpt-test",
    timeoutMs: 5_000,
    readApiKey: async () => "secret",
    fetchImpl: async () => current,
  });
  await assert.rejects(provider.generate(input({ webSearch: true })), /required but did not run/u);
  current = response(true, "https://invented.example/source");
  await assert.rejects(provider.generate(input({ webSearch: true })), /did not return/u);
});

test("Aerial Workflow Table enriches only empty manual cells and preserves exact manual text", async () => {
  const provider = new AerialWorkflowTableProvider({
    baseUrl: "http://aerial.test/v1",
    apiKeyFile: "key.txt",
    model: "gpt-test",
    timeoutMs: 5_000,
    readApiKey: async () => "secret",
    fetchImpl: async () => new Response(JSON.stringify({
      output: [
        {
          type: "web_search_call",
          action: { sources: [{ url: "https://example.com/alpha", title: "Alpha evidence" }] },
        },
        {
          type: "message",
          content: [{
            type: "output_text",
            text: JSON.stringify({
              columns: ["Name", "Strength"],
              rows: [{
                values: [" Alpha ", "Fast"],
                sourceUrls: ["https://example.com/alpha"],
              }],
            }),
          }],
        },
      ],
    })),
  });
  const result = await provider.generate(input({
    manualRows: [[" Alpha ", ""]],
    webSearch: true,
  }));
  assert.deepEqual(result.rows, [{
    values: [" Alpha ", "Fast"],
    sourceUrls: ["https://example.com/alpha"],
  }]);
});

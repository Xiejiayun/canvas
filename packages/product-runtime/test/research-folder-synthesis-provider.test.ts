import assert from "node:assert/strict";
import { test } from "node:test";

import {
  AerialResearchFolderSynthesisProvider,
  deterministicResearchFolderSynthesisProvider,
} from "../src/index.js";

const signal = new AbortController().signal;
const analysis = {
  ordinal: 0,
  sourceId: "source-1",
  sourceRevisionId: "source-revision-1",
  fileName: "evidence.md",
  contentHash: `sha256:${"a".repeat(64)}`,
  inputCharacters: 100,
  processedCharacters: 100,
  truncated: false,
  summary: "Grounded summary",
};

test("deterministic Folder Synthesis remains grounded in per-file text and exact pins", async () => {
  const summary = await deterministicResearchFolderSynthesisProvider.summarizeMember({
    fileName: analysis.fileName,
    contentHash: analysis.contentHash,
    text: "Durable evidence from the pinned file.",
    instructions: "Keep decisions",
    signal,
  });
  const synthesis = await deterministicResearchFolderSynthesisProvider.synthesize({
    folderName: "Evidence",
    instructions: "Keep decisions",
    analyses: [{ ...analysis, summary }],
    signal,
  });
  assert.match(summary, /Durable evidence/u);
  assert.match(synthesis, /source-revision-1/u);
  assert.match(synthesis, /Processed characters: 100\/100/u);
});

test("Aerial Folder Synthesis performs one closed per-file call before aggregate synthesis", async () => {
  const requests: Array<Record<string, unknown>> = [];
  const outputs = [JSON.stringify({ summary: "Member summary" }), JSON.stringify({ synthesis: "# Aggregate" })];
  const provider = new AerialResearchFolderSynthesisProvider({
    baseUrl: "http://aerial.test/v1",
    apiKeyFile: "key.txt",
    model: "gpt-test",
    timeoutMs: 5_000,
    readApiKey: async () => "secret",
    fetchImpl: async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      const output = outputs.shift()!;
      return new Response(JSON.stringify({ output: [{ content: [{ type: "output_text", text: output }] }] }));
    },
  });
  assert.equal(await provider.summarizeMember({
    fileName: analysis.fileName,
    contentHash: analysis.contentHash,
    text: "Pinned text",
    instructions: "Keep decisions",
    signal,
    modelId: "gpt-route",
  }), "Member summary");
  assert.equal(await provider.synthesize({
    folderName: "Evidence",
    instructions: "Keep decisions",
    analyses: [analysis],
    signal,
    modelId: "gpt-route",
  }), "# Aggregate");
  assert.equal(requests.length, 2);
  assert.equal(requests[0]?.["model"], "gpt-route");
  assert.match(String(requests[1]?.["input"]), /source-revision-1/u);
});

test("Aerial Folder Synthesis rejects undeclared provider output", async () => {
  const provider = new AerialResearchFolderSynthesisProvider({
    baseUrl: "http://aerial.test/v1",
    apiKeyFile: "key.txt",
    model: "gpt-test",
    timeoutMs: 5_000,
    readApiKey: async () => "secret",
    fetchImpl: async () => new Response(JSON.stringify({
      output: [{ content: [{ type: "output_text", text: JSON.stringify({ summary: "x", hidden: true }) }] }],
    })),
  });
  await assert.rejects(provider.summarizeMember({
    fileName: analysis.fileName,
    contentHash: analysis.contentHash,
    text: "Pinned text",
    instructions: "Keep decisions",
    signal,
  }), /unknown field/u);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  AerialWorkflowDeepResearchProvider,
  deterministicWorkflowDeepResearchProvider,
  type WorkflowDeepResearchInput,
} from "../src/index.js";

function input(overrides: Partial<WorkflowDeepResearchInput> = {}): WorkflowDeepResearchInput {
  return {
    topic: "Compare current AI workspace products",
    instructions: "Separate product claims from independent evidence.",
    context: ["Focus on research workflows."],
    documents: [{
      sourceId: "doc-1",
      revisionId: "revision-1",
      kind: "file",
      title: "Internal brief",
      contentHash: `sha256:${"a".repeat(64)}`,
      text: "The internal brief prioritizes citations.",
      inputCharacters: 41,
      truncated: false,
    }],
    webSearch: true,
    documentSearch: true,
    allowedDomains: ["example.com"],
    blockedDomains: ["ads.example.net"],
    categories: ["product research"],
    startDate: "2026-01-01",
    endDate: "2026-07-31",
    maxSteps: 2,
    plannerModelId: "planner-model",
    writerModelId: "writer-model",
    signal: new AbortController().signal,
    ...overrides,
  };
}

function response(payload: unknown, sources?: Array<{ url: string; title: string }>): Response {
  return new Response(JSON.stringify({
    output: [
      ...(sources === undefined ? [] : [{ type: "web_search_call", action: { sources } }]),
      {
        type: "message",
        content: [{ type: "output_text", text: JSON.stringify(payload), annotations: [] }],
      },
    ],
  }));
}

test("deterministic Deep Research is explicit about simulation and preserves document provenance", async () => {
  const result = await deterministicWorkflowDeepResearchProvider.research(input({ webSearch: false }));
  assert.equal(result.mode, "simulated");
  assert.equal(result.webSearchUsed, false);
  assert.equal(result.documentSearchUsed, true);
  assert.deepEqual(result.steps[0]?.sourceRefs, ["doc-1"]);
  assert.deepEqual(result.sources.documents[0], {
    sourceId: "doc-1",
    revisionId: "revision-1",
    kind: "file",
    title: "Internal brief",
    contentHash: `sha256:${"a".repeat(64)}`,
    inputCharacters: 41,
    processedCharacters: 41,
    truncated: false,
  });
  await assert.rejects(
    deterministicWorkflowDeepResearchProvider.research(input()),
    /cannot perform Web search/u,
  );
});

test("Aerial Deep Research plans, investigates in a loop, writes, and binds exact citations", async () => {
  const requests: Array<Record<string, unknown>> = [];
  const queued = [
    response({
      title: "AI workspace research",
      objective: "Compare workflow depth and evidence quality.",
      questions: ["What workflows are supported?", "How is evidence preserved?"],
    }, []),
    response({
      summary: "Workflow products differ in orchestration depth.",
      findings: [{
        claim: "Product Alpha supports multi-step workflows.",
        evidence: "Its official guide documents multi-step runs.",
        sourceUrls: ["https://example.com/workflows"],
        sourceRefs: ["doc-1"],
      }],
    }, [{ url: "https://example.com/workflows", title: "Workflow guide" }]),
    response({
      summary: "Evidence quality depends on durable citations.",
      findings: [{
        claim: "Product Beta persists source links.",
        evidence: "Its research guide describes citations.",
        sourceUrls: ["https://example.com/citations"],
        sourceRefs: [],
      }],
    }, [{ url: "https://example.com/citations", title: "Citation guide" }]),
    response({
      title: "AI workspace comparison",
      executiveSummary: "Durable orchestration and exact citations are the key differentiators.",
      sections: [{
        heading: "Findings",
        body: "Alpha has deeper workflows; Beta emphasizes citations.",
        sourceUrls: ["https://example.com/workflows", "https://example.com/citations"],
        sourceRefs: ["doc-1"],
      }],
      limitations: ["Only two public product guides were examined."],
    }),
  ];
  const provider = new AerialWorkflowDeepResearchProvider({
    baseUrl: "http://aerial.test/v1",
    apiKeyFile: "key.txt",
    model: "fallback-model",
    timeoutMs: 5_000,
    readApiKey: async () => "secret",
    fetchImpl: async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      const next = queued.shift();
      if (next === undefined) throw new Error("Unexpected Deep Research request");
      return next;
    },
  });
  const result = await provider.research(input());
  assert.equal(result.mode, "live");
  assert.equal(result.webSearchUsed, true);
  assert.deepEqual(result.plan.steps.map((step) => step.stepId), ["step-1", "step-2"]);
  assert.deepEqual(result.sources.web, [
    { url: "https://example.com/workflows", title: "Workflow guide" },
    { url: "https://example.com/citations", title: "Citation guide" },
  ]);
  assert.deepEqual(result.report.sections[0]?.sourceRefs, ["doc-1"]);
  assert.deepEqual(requests.map((request) => request["model"]), [
    "planner-model", "writer-model", "writer-model", "writer-model",
  ]);
  assert.deepEqual(requests[0]?.["tools"], [{
    type: "web_search",
    search_context_size: "high",
    filters: {
      allowed_domains: ["example.com"],
    },
  }]);
  assert.equal(requests[0]?.["tool_choice"], "required");
  assert.deepEqual(requests[0]?.["include"], ["web_search_call.action.sources"]);
  assert.equal(requests[3]?.["tools"], undefined);
});

test("Aerial Deep Research rejects missing Web execution and invented step citations", async () => {
  const queued = [
    response({ title: "Plan", objective: "Investigate", questions: ["Question"] }),
  ];
  const provider = new AerialWorkflowDeepResearchProvider({
    baseUrl: "http://aerial.test/v1",
    apiKeyFile: "key.txt",
    model: "fallback-model",
    timeoutMs: 5_000,
    readApiKey: async () => "secret",
    fetchImpl: async () => queued.shift()!,
  });
  await assert.rejects(provider.research(input({ maxSteps: 1 })), /required but did not run/u);

  const invented = [
    response({ title: "Plan", objective: "Investigate", questions: ["Question"] }, []),
    response({
      summary: "Summary",
      findings: [{
        claim: "Claim",
        evidence: "Evidence",
        sourceUrls: ["https://invented.example/source"],
        sourceRefs: [],
      }],
    }, [{ url: "https://example.com/actual", title: "Actual" }]),
  ];
  const strictProvider = new AerialWorkflowDeepResearchProvider({
    baseUrl: "http://aerial.test/v1",
    apiKeyFile: "key.txt",
    model: "fallback-model",
    timeoutMs: 5_000,
    readApiKey: async () => "secret",
    fetchImpl: async () => invented.shift()!,
  });
  await assert.rejects(strictProvider.research(input({ maxSteps: 1 })), /not supplied/u);
});

test("Aerial Deep Research enforces allowed and blocked domains on returned evidence", async () => {
  const outsideAllowed = new AerialWorkflowDeepResearchProvider({
    baseUrl: "http://aerial.test/v1",
    apiKeyFile: "key.txt",
    model: "fallback-model",
    timeoutMs: 5_000,
    readApiKey: async () => "secret",
    fetchImpl: async () => response(
      { title: "Plan", objective: "Investigate", questions: ["Question"] },
      [{ url: "https://outside.example.net/source", title: "Outside" }],
    ),
  });
  await assert.rejects(
    outsideAllowed.research(input({ maxSteps: 1 })),
    /outside the configured domain policy/u,
  );

  const blockedSubdomain = new AerialWorkflowDeepResearchProvider({
    baseUrl: "http://aerial.test/v1",
    apiKeyFile: "key.txt",
    model: "fallback-model",
    timeoutMs: 5_000,
    readApiKey: async () => "secret",
    fetchImpl: async () => response(
      { title: "Plan", objective: "Investigate", questions: ["Question"] },
      [{ url: "https://news.ads.example.net/source", title: "Blocked" }],
    ),
  });
  await assert.rejects(
    blockedSubdomain.research(input({ allowedDomains: [], maxSteps: 1 })),
    /outside the configured domain policy/u,
  );
});

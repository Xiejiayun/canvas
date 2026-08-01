import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import type {
  BrowserActionBatchRequest,
  BrowserSessionCreateRequest,
  BrowserSessionSnapshot,
} from "@societas/browser-protocol";

import {
  AerialWorkflowBrowserProvider,
  HttpWorkflowBrowserRunner,
  type WorkflowBrowserInput,
  type WorkflowBrowserRunner,
} from "../src/index.js";

const IMAGE = Buffer.from([0xff, 0xd8, 0xff]);
const IMAGE_BASE64 = IMAGE.toString("base64");
const IMAGE_SHA = `sha256:${createHash("sha256").update(IMAGE).digest("hex")}`;

function snapshot(overrides: Partial<BrowserSessionSnapshot> = {}): BrowserSessionSnapshot {
  return {
    sessionId: "session-1",
    status: "ready",
    url: "https://example.com/",
    title: "Example",
    screenshot: { mediaType: "image/jpeg", base64: IMAGE_BASE64, bytes: IMAGE.length, sha256: IMAGE_SHA },
    totalBytes: IMAGE.length,
    audit: [{
      sequence: 1,
      at: "2026-08-01T00:00:00.000Z",
      action: "navigation",
      status: "executed",
      url: "https://example.com/",
      detail: "Opened example.com.",
      durationMs: 20,
    }],
    visitedUrls: ["https://example.com/"],
    ...overrides,
  };
}

function input(overrides: Partial<WorkflowBrowserInput> = {}): WorkflowBrowserInput {
  return {
    sessionId: "session-1",
    task: "Summarize the visible page",
    instructions: "Read the heading",
    context: [],
    startUrl: "https://example.com/",
    allowedDomains: ["example.com"],
    allowedActions: ["screenshot", "scroll", "click", "type"],
    readOnly: true,
    maxSteps: 4,
    timeoutMs: 60_000,
    maxScreenshotBytes: 1_000_000,
    maxTotalBytes: 8_000_000,
    modelId: "browser-model",
    signal: new AbortController().signal,
    ...overrides,
  };
}

class CapturingRunner implements WorkflowBrowserRunner {
  created?: BrowserSessionCreateRequest;
  executed: BrowserActionBatchRequest[] = [];
  closed = 0;
  constructor(readonly responses: BrowserSessionSnapshot[]) {}
  async create(value: BrowserSessionCreateRequest) {
    this.created = value;
    return this.responses[0]!;
  }
  async execute(_sessionId: string, value: BrowserActionBatchRequest) {
    this.executed.push(value);
    return this.responses[this.executed.length]!;
  }
  async close() { this.closed += 1; }
}

test("HTTP Browser runner sends JSON only for requests with bodies", async () => {
  const requests: RequestInit[] = [];
  const runner = new HttpWorkflowBrowserRunner({
    baseUrl: "https://runner.example",
    tokenFile: "token.txt",
    timeoutMs: 60_000,
    readToken: async () => "runner-token-with-24-characters",
    fetchImpl: async (_url, init) => {
      requests.push(init ?? {});
      return new Response(null, { status: 204 });
    },
  });

  await runner.close("session-1");

  assert.equal(requests[0]?.method, "DELETE");
  assert.equal(new Headers(requests[0]?.headers).has("content-type"), false);
  assert.equal(new Headers(requests[0]?.headers).get("authorization"), "Bearer runner-token-with-24-characters");
});

test("HTTP Browser runner rejects oversized responses before JSON parsing", async () => {
  const runner = new HttpWorkflowBrowserRunner({
    baseUrl: "https://runner.example",
    tokenFile: "token.txt",
    timeoutMs: 60_000,
    readToken: async () => "runner-token-with-24-characters",
    fetchImpl: async () => new Response("{}", { headers: { "content-length": "8000001" } }),
  });

  await assert.rejects(() => runner.create({
    sessionId: "session-1",
    startUrl: "https://example.com/",
    allowedDomains: ["example.com"],
    allowedActions: ["screenshot"],
    readOnly: true,
    maxScreenshotBytes: 1_000_000,
    maxTotalBytes: 4_000_000,
    timeoutMs: 60_000,
  }, new AbortController().signal), /response is too large/u);
});

test("Aerial Browser drives a compact visual function loop and returns a closed durable result", async () => {
  const runner = new CapturingRunner([snapshot(), snapshot({
    totalBytes: IMAGE.length * 2,
    audit: [
      ...snapshot().audit,
      {
        sequence: 2,
        at: "2026-08-01T00:00:01.000Z",
        action: "scroll",
        status: "executed",
        url: "https://example.com/",
        detail: "Scrolled by 0,400.",
        durationMs: 10,
      },
    ],
  })]);
  const bodies: Record<string, unknown>[] = [];
  const provider = new AerialWorkflowBrowserProvider({
    baseUrl: "https://aerial.example/v1",
    apiKeyFile: "key.txt",
    model: "default-model",
    timeoutMs: 60_000,
    runner,
    readApiKey: async () => "api-key",
    fetchImpl: async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(JSON.stringify(bodies.length === 1 ? {
        output: [{
          type: "function_call",
          name: "browser_action",
          call_id: "call-1",
          arguments: JSON.stringify({ actions: [{ type: "scroll", x: 640, y: 360, scrollX: 0, scrollY: 400 }] }),
        }],
      } : {
        output: [{ type: "message", content: [{ type: "output_text", text: "The page shows an example heading." }] }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  const result = await provider.browse(input());
  assert.equal(result.status, "completed");
  assert.equal(result.mode, "live");
  assert.equal(result.summary, "The page shows an example heading.");
  assert.equal(result.audit.length, 2);
  assert.equal(runner.created?.readOnly, true);
  assert.deepEqual(runner.executed[0]?.actions.map((action) => action.type), ["scroll"]);
  assert.equal(runner.closed, 1);
  const secondInput = bodies[1]?.["input"] as Array<Record<string, unknown>>;
  assert.equal(secondInput.some((item) => item["type"] === "function_call_output"), true);
  assert.equal(JSON.stringify(secondInput).includes(`data:image/jpeg;base64,${IMAGE_BASE64}`), true);
  assert.equal(Object.hasOwn(bodies[1]!, "previous_response_id"), false);
});

test("Aerial Browser terminates before a confirmation-required action and redacts typed content", async () => {
  const pendingText = "private-value-that-must-not-be-persisted";
  const runner = new CapturingRunner([snapshot(), snapshot({
    status: "confirmation_required",
    totalBytes: IMAGE.length * 2,
    pendingAction: {
      action: { type: "type", text: pendingText },
      reason: "Typing is disabled in read-only Browser mode.",
      target: "input Search",
    },
    audit: [
      ...snapshot().audit,
      {
        sequence: 2,
        at: "2026-08-01T00:00:01.000Z",
        action: "type",
        status: "confirmation_required",
        url: "https://example.com/",
        detail: "Typing requires confirmation.",
        durationMs: 1,
      },
    ],
  })]);
  const provider = new AerialWorkflowBrowserProvider({
    baseUrl: "https://aerial.example/v1",
    apiKeyFile: "key.txt",
    model: "default-model",
    timeoutMs: 60_000,
    runner,
    readApiKey: async () => "api-key",
    fetchImpl: async () => new Response(JSON.stringify({
      output: [{
        type: "function_call",
        name: "browser_action",
        call_id: "call-1",
        arguments: JSON.stringify({ actions: [{ type: "type", text: pendingText }] }),
      }],
    }), { status: 200, headers: { "content-type": "application/json" } }),
  });
  const result = await provider.browse(input());
  assert.equal(result.status, "confirmation_required");
  assert.equal(result.pendingAction?.type, "type");
  assert.equal(JSON.stringify(result).includes(pendingText), false);
  assert.equal(runner.closed, 1);
});

test("Aerial Browser rejects runner screenshots and URLs that violate product-owned policy", async () => {
  for (const invalid of [
    snapshot({ screenshot: { mediaType: "image/jpeg", base64: IMAGE_BASE64, bytes: IMAGE.length, sha256: `sha256:${"a".repeat(64)}` } }),
    snapshot({ url: "https://evil.test/" }),
  ]) {
    const runner = new CapturingRunner([invalid]);
    const provider = new AerialWorkflowBrowserProvider({
      baseUrl: "https://aerial.example/v1",
      apiKeyFile: "key.txt",
      model: "default-model",
      timeoutMs: 60_000,
      runner,
      readApiKey: async () => "api-key",
      fetchImpl: async () => { throw new Error("model must not run"); },
    });
    await assert.rejects(() => provider.browse(input()), /screenshot digest|domain policy/u);
  }
});

test("Aerial Browser closes its isolated session when execution is cancelled", async () => {
  const runner = new CapturingRunner([snapshot()]);
  const controller = new AbortController();
  controller.abort(new Error("workflow cancelled"));
  const provider = new AerialWorkflowBrowserProvider({
    baseUrl: "https://aerial.example/v1",
    apiKeyFile: "key.txt",
    model: "default-model",
    timeoutMs: 60_000,
    runner,
    readApiKey: async () => "api-key",
    fetchImpl: async (_url, init) => {
      assert.equal(init?.signal?.aborted, true);
      throw init?.signal?.reason;
    },
  });

  await assert.rejects(() => provider.browse(input({ signal: controller.signal })), /workflow cancelled/u);
  assert.equal(runner.closed, 1);
});

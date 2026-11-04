import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import { createStructuredWorkflowProviders, OpenAiWorkflowModel } from "../src/workflow-structured-provider.js";

const listInput = () => ({ prompt: "List the release tasks", context: ["发布前检查键盘导航；保留现有文字"], maxItems: 3, signal: new AbortController().signal });
const tableInput = () => ({ prompt: "Organize the release tasks", context: ["Keyboard review is owned by Lin"], columns: ["Task", "Owner"], manualRows: [], maxRows: 3, webSearch: false, signal: new AbortController().signal });

for (const protocol of ["openai-responses", "openai-chat-completions"] as const) test(`${protocol} runs bounded account List and Table requests over real HTTP`, async t => {
  const requests: Array<{ url: string; authorization: string | undefined; body: Record<string, unknown> }> = [];
  const errors: unknown[] = [];
  const server = createServer((request, response) => {
    void (async () => {
      let text = ""; for await (const chunk of request) text += String(chunk);
      const body = JSON.parse(text) as Record<string, unknown>;
      requests.push({ url: request.url!, authorization: request.headers.authorization, body });
      const name = protocol === "openai-responses" ? (body["text"] as { format: { name: string } }).format.name : (body["response_format"] as { json_schema: { name: string } }).json_schema.name;
      const payload = name === "workflow_list_items" ? { items: ["检查键盘导航", "保留现有文字"] } : { columns: ["Task", "Owner"], rows: [{ values: ["Keyboard review", "Lin"], sourceUrls: [] }] };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(protocol === "openai-responses" ? { status: "completed", output: [{ content: [{ type: "output_text", text: JSON.stringify(payload) }] }] } : { choices: [{ finish_reason: "stop", message: { content: JSON.stringify(payload) } }] }));
    })().catch(error => { errors.push(error); response.statusCode = 500; response.end(); });
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(async () => { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); });
  const address = server.address(); assert.ok(address && typeof address !== "string");
  let currentChecks = 0;
  const providers = createStructuredWorkflowProviders(new OpenAiWorkflowModel({ protocol, baseUrl: `http://127.0.0.1:${address.port}/v1`, model: "own-model", timeoutMs: 5_000, apiKey: "fixture-account-key", assertCurrent: async () => { currentChecks++; } }));
  assert.deepEqual(await providers.listProvider.generate(listInput()), { providerId: "account-model-connection", mode: "live", items: ["检查键盘导航", "保留现有文字"] });
  assert.deepEqual(await providers.tableProvider.generate(tableInput()), { providerId: "account-model-connection", mode: "live", webSearchUsed: false, columns: ["Task", "Owner"], rows: [{ values: ["Keyboard review", "Lin"], sourceUrls: [] }], sources: [] });
  assert.equal(currentChecks, 4);
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.equal(request.url, `/v1/${protocol === "openai-responses" ? "responses" : "chat/completions"}`);
    assert.equal(request.authorization, "Bearer fixture-account-key"); assert.equal(request.body["model"], "own-model");
    assert.equal(request.body["store"], false); assert.equal(request.body["tools"], undefined);
  }
  assert.match(JSON.stringify(requests[0]!.body), /发布前检查键盘导航/);
  assert.match(JSON.stringify(requests[1]!.body), /Keyboard review is owned by Lin/);
  await assert.rejects(providers.tableProvider.generate({ ...tableInput(), webSearch: true }), /verified search support/);
  await assert.rejects(providers.listProvider.generate({ ...listInput(), modelId: "service-model" }), /differs from your selected/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(providers.listProvider.generate({ ...listInput(), signal: controller.signal }), { name: "AbortError" });
  assert.equal(requests.length, 2, "Unsupported search, foreign model and cancellation never send a request");
  assert.deepEqual(errors, []);
});

test("structured tables preserve columns and manual cells, and reject fabricated citations", async () => {
  let payload: unknown = { columns: ["Task", "Owner"], rows: [{ values: ["  Keyboard review  ", "Lin"], sourceUrls: [] }] };
  const provider = createStructuredWorkflowProviders({ id: "fixture-account", async generate(input) { return input.parse(payload); } }).tableProvider;
  const input = { ...tableInput(), manualRows: [["  Keyboard review  ", ""]] };
  assert.equal((await provider.generate(input)).rows[0]!.values[0], "  Keyboard review  ");
  for (const invalid of [
    { columns: ["Owner", "Task"], rows: [{ values: ["Lin", "Keyboard review"], sourceUrls: [] }] },
    { columns: input.columns, rows: [{ values: ["Keyboard review", "Lin"], sourceUrls: [] }] },
    { columns: input.columns, rows: [{ values: ["  Keyboard review  ", "Lin"], sourceUrls: ["https://invented.example/source"] }] },
    { columns: input.columns, rows: [] },
  ]) { payload = invalid; await assert.rejects(provider.generate(input)); }
});

test("structured responses reject incomplete, refused, malformed and oversized output without reflecting private text", async () => {
  let response = Response.json({});
  const providers = createStructuredWorkflowProviders(new OpenAiWorkflowModel({ protocol: "openai-responses", baseUrl: "https://fixture.invalid/v1", model: "own-model", timeoutMs: 5_000, assertCurrent: async () => {}, fetchImpl: async () => response }));
  for (const body of [
    { status: "incomplete", output: [{ content: [{ type: "output_text", text: '{"items":["private-value"]}' }] }] },
    { output: [{ content: [{ type: "refusal", refusal: "private-value" }] }] },
    { output: [{ content: [{ type: "output_text", text: "private-value-invalid-json" }] }] },
    { output: [{ content: [{ type: "output_text", text: '{"items":[],"private-value":true}' }] }] },
  ]) {
    response = Response.json(body);
    await assert.rejects(providers.listProvider.generate(listInput()), error => error instanceof Error && !error.message.includes("private-value"));
  }
  response = new Response("private-value".repeat(200_000));
  await assert.rejects(providers.listProvider.generate(listInput()), /exceeds the supported size/);
  response = new Response("private-value", { status: 401 });
  await assert.rejects(providers.listProvider.generate(listInput()), /^Error: Account workflow model failed with HTTP 401\.$/);
});

test("a changed connection cannot deliver an otherwise valid late response", async () => {
  let current = true, requests = 0;
  const providers = createStructuredWorkflowProviders(new OpenAiWorkflowModel({ protocol: "openai-responses", baseUrl: "https://fixture.invalid/v1", model: "own-model", timeoutMs: 5_000,
    assertCurrent: async () => { if (!current) throw new Error("Connection changed"); },
    fetchImpl: async () => { requests++; current = false; return Response.json({ output: [{ content: [{ type: "output_text", text: '{"items":["Old result"]}' }] }] }); },
  }));
  await assert.rejects(providers.listProvider.generate(listInput()), /Connection changed/);
  await assert.rejects(providers.listProvider.generate(listInput()), /Connection changed/);
  assert.equal(requests, 1);
});

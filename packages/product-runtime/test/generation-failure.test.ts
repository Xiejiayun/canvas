import assert from "node:assert/strict";
import test from "node:test";

import { GenerationFailure, generationErrorMetadata, generationFailureDetails, generationFailureDiagnostic, isGenerationFailureCode } from "../src/generation-failure.js";
import { OpenAiPrototypeGenerationProvider, type PrototypeGenerationInput } from "../src/prototype-generation-provider.js";

const input: PrototypeGenerationInput = { kind: "architecture", prototypeId: "failure-test", intent: "private user prompt", now: "2026-09-14T00:00:00.000Z" };

test("generation failures copy only safe operational metadata and keep it immutable", () => {
  const raw = { provider: "copilot-sdk" as const, stage: "task" as const, taskKind: "workspace" as const, model: "gpt-5.6-sol", stepIndex: 2, attempt: 2, elapsedMs: 180_003, timeoutMs: 180_000, message: "private error", cause: new Error("secret"), prompt: "private prompt", token: "secret", stack: "private trace" };
  const failure = new GenerationFailure("generation_task_incomplete", raw);
  raw.model = "changed-model";
  assert.deepEqual(generationFailureDetails(failure), {
    code: "generation_task_incomplete",
    message: "The generation provider did not complete the active TODO.",
    diagnostic: { provider: "copilot-sdk", stage: "task", model: "gpt-5.6-sol", taskKind: "workspace", stepIndex: 2, attempt: 2, elapsedMs: 180_003, timeoutMs: 180_000, errorCategory: "unknown" },
  });
  assert.equal(Object.isFrozen(failure), true);
  assert.equal(Object.isFrozen(failure.diagnostic), true);
});

test("unknown errors and forged provider failures cannot supply public messages or log fields", () => {
  for (const error of [new Error("Bearer secret-token"), { code: "generation_timeout", message: "private error", diagnostic: { provider: "copilot-sdk", stage: "task", token: "secret" } }, null]) {
    assert.deepEqual(generationFailureDetails(error), { code: "generation_provider_failed", message: "The configured generation provider could not produce a valid draft." });
  }
  assert.deepEqual(generationFailureDetails(new GenerationFailure("generation_provider_failed")), { code: "generation_provider_failed", message: "The configured generation provider could not produce a valid draft." });
  assert.equal(isGenerationFailureCode("generation_timeout"), true);
  assert.equal(isGenerationFailureCode("Bearer secret-token"), false);
  assert.equal(isGenerationFailureCode("toString"), false);
});

test("HTTP diagnostic parsing rejects secret-bearing model identifiers and invalid scalar values", () => {
  for (const model of ["Bearer secret", "https://host.test/model?key=secret", "github_pat_private", "ghp_private", "sk-secret", "x".repeat(97)]) {
    assert.deepEqual(generationFailureDiagnostic({ provider: "openai-compatible", stage: "request", model, stepIndex: -1, attempt: Infinity, elapsedMs: NaN, timeoutMs: "secret", httpStatus: 600, taskKind: "secret task label", error: "private" }), { provider: "openai-compatible", stage: "request" });
  }
  assert.equal(generationFailureDiagnostic({ provider: "secret", stage: "request" }), undefined);
  assert.equal(generationFailureDiagnostic({ provider: "copilot-sdk", stage: "private user content" }), undefined);
});

test("diagnostic enums reject arbitrary identifiers, messages and nested provider payloads", () => {
  const base = { provider: "copilot-sdk", stage: "session" };
  for (const secret of ["private_identifier", "ghp_secret", "Bearer token", "https://private.test/?token=secret", "toString", "x".repeat(500)]) {
    assert.deepEqual(generationFailureDiagnostic({ ...base, errorCategory: secret, operation: secret, providerErrorCode: secret, validationCode: secret, cause: { code: "ECONNRESET" }, message: secret }), base);
    assert.deepEqual(generationErrorMetadata({ errorType: secret, errorCode: secret, statusCode: secret, message: secret, stack: secret, url: secret, providerCallId: secret }), {});
  }
  const safe = { ...base, errorCategory: "validation", operation: "native_validate", providerErrorCode: "ECONNRESET", validationCode: "invalid_operations_json", httpStatus: 502 };
  assert.deepEqual(generationFailureDiagnostic({ ...safe, message: "private", token: "secret" }), safe);
});

test("structured provider errors retain only allowlisted categories, codes and numeric HTTP statuses", () => {
  for (const errorType of ["authentication", "authorization", "quota", "rate_limit", "context_limit"]) {
    assert.deepEqual(generationErrorMetadata({ errorType, message: "secret", stack: "secret", providerCallId: "secret" }), { errorCategory: errorType });
  }
  assert.deepEqual(generationErrorMetadata({ errorType: "quota", errorCode: "billing_not_configured", statusCode: 402, message: "secret" }), { errorCategory: "quota", providerErrorCode: "billing_not_configured", httpStatus: 402 });
  assert.deepEqual(generationErrorMetadata({ errorType: "rate_limit", errorCode: "user_weekly_rate_limited", statusCode: 429 }), { errorCategory: "rate_limit", providerErrorCode: "user_weekly_rate_limited", httpStatus: 429 });
  assert.deepEqual(generationErrorMetadata({ errorType: "query", statusCode: 503 }), { errorCategory: "provider", httpStatus: 503 });
  for (const [status, errorCategory] of [[401, "authentication"], [403, "authorization"], [413, "quota"], [429, "rate_limit"], [502, "provider"]]) assert.deepEqual(generationErrorMetadata({ status }), { httpStatus: status, errorCategory });
  for (const [code, statusCode, errorCategory] of [
    ["artifact_upload_quota", 413, "quota"],
    ["artifact_upload_expired", 409, "missing_artifact"],
    ["resource_not_found", 404, "missing_artifact"],
    ["artifact_resource_missing", 409, "missing_artifact"],
    ["artifact_resource_integrity", 400, "validation"],
  ] as const) {
    assert.deepEqual(generationErrorMetadata({ code, statusCode, message: "secret resource path" }), { providerErrorCode: code, httpStatus: statusCode, errorCategory });
  }
  for (const operation of ["native_resource_stage", "native_resource_read", "native_appearance_read", "native_geometry_read", "native_commit"] as const) {
    assert.deepEqual(generationFailureDiagnostic({ provider: "openai-compatible", stage: "artifact_validation", operation, message: "secret" }), { provider: "openai-compatible", stage: "artifact_validation", operation });
  }
  for (const status of ["401", NaN, Infinity, 401.5, 99, 600]) assert.deepEqual(generationErrorMetadata({ status }), {});
});

test("transport causes are bounded and cycles and raw error messages cannot become metadata", () => {
  const cause = Object.assign(new Error("Bearer private-token"), { code: "ECONNRESET" });
  assert.deepEqual(generationErrorMetadata(new TypeError("fetch failed at private URL", { cause })), { errorCategory: "transport", providerErrorCode: "ECONNRESET" });
  assert.deepEqual(generationErrorMetadata(new Error("HTTP 429 ECONNRESET private body")), {});
  const cyclic: { cause?: unknown } = {}; cyclic.cause = cyclic;
  assert.deepEqual(generationErrorMetadata(cyclic), {});
  assert.deepEqual(generationErrorMetadata({ cause: { cause: { cause: { cause } } } }), {});
});

for (const phase of ["authentication", "request", "response", "artifact_validation"] as const) test(`OpenAI diagnostics redact provider data from ${phase} failures`, async () => {
  let calls = 0;
  const provider = new OpenAiPrototypeGenerationProvider({
    protocol: "openai-responses", baseUrl: "https://private-host.test?key=secret", model: "gpt-5.6-sol", timeoutMs: 1_000, apiKeyFile: "private-key-path",
    readApiKey: async () => { if (phase === "authentication") throw new Error("private-key-path secret-token"); return "secret-token"; },
    fetchImpl: (async () => {
      calls += 1;
      if (phase === "request") throw new TypeError("secret-token upstream response");
      if (phase === "response") return new Response("secret-token invalid JSON");
      return Response.json({ output: [{ content: [{ type: "output_text", text: JSON.stringify({ private: "secret-token invalid artifact" }) }] }] });
    }) as typeof fetch,
  });
  await assert.rejects(provider.generate(input), (error: unknown) => {
    const details = generationFailureDetails(error);
    assert.equal(details.code, phase === "authentication" ? "generation_provider_authentication_failed" : phase === "response" ? "generation_response_invalid" : phase === "artifact_validation" ? "generation_artifact_invalid" : "generation_provider_failed");
    assert.equal(details.diagnostic?.provider, "openai-compatible");
    assert.equal(details.diagnostic?.stage, phase);
    assert.equal(details.diagnostic?.attempt, phase === "authentication" ? undefined : phase === "artifact_validation" ? 2 : 1);
    assert.doesNotMatch(JSON.stringify(details), /secret-token|private-host|private-key-path|private user prompt|cause|stack/);
    return true;
  });
  assert.equal(calls, phase === "authentication" ? 0 : phase === "artifact_validation" ? 2 : 1);
});

test("OpenAI caller cancellation preserves elapsed time and stage without retaining a timeout or private reason", async () => {
  const controller = new AbortController();
  const provider = new OpenAiPrototypeGenerationProvider({
    protocol: "openai-responses", baseUrl: "https://provider.example.test", model: "gpt-5.6-sol", timeoutMs: 10,
    fetchImpl: (async (_url, options) => new Promise<Response>((_resolve, reject) => {
      assert.equal(options?.signal, controller.signal);
      controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
      controller.abort(new Error("secret-token private cancellation reason"));
    })) as typeof fetch,
  });
  await assert.rejects(provider.generate({ ...input, signal: controller.signal }), (error: unknown) => {
    const details = generationFailureDetails(error);
    assert.equal(details.code, "generation_cancelled");
    assert.equal(details.diagnostic?.stage, "request");
    assert.equal(details.diagnostic?.timeoutMs, undefined);
    assert.equal(details.diagnostic?.attempt, 1);
    assert.ok((details.diagnostic?.elapsedMs ?? -1) >= 0);
    assert.doesNotMatch(JSON.stringify(details), /secret-token|private cancellation reason|private user prompt|cause|stack/);
    return true;
  });
});

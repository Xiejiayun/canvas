import assert from "node:assert/strict";
import { access, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createEmptyDocument } from "@societas/scene-core";

import type { CopilotClientOptions, PermissionRequest, SessionConfig, SessionEvent, SessionEventHandler, ToolInvocation } from "@github/copilot-sdk";

import {
  CopilotPrototypeGenerationProvider,
  createCopilotWorkflowModel,
  listCopilotModels,
  testCopilotConnection,
  type CopilotSdkClient,
  type CopilotSdkSession,
} from "../src/copilot-prototype-generation-provider.js";
import { buildDocument, type PrototypeGenerationInput, type PrototypeGenerationProgress, type PrototypeGenerationCheckpoint } from "../src/prototype-generation-provider.js";
import { htmlAppResponse } from "./fixtures/html-app.js";
import { htmlInspectorFixture } from "./fixtures/html-inspector.js";
import { htmlAppDesignFixture } from "./fixtures/html-app-design.js";
import { createCopilotShellTools, resolveCopilotShellTools, type CopilotShellToolsOptions } from "../src/copilot-shell-tools.js";
import { GenerationFailure, generationFailureDetails } from "../src/generation-failure.js";
import type { NativeArtifactEditInput } from "../src/native-artifact-edit-provider.js";
import type { NativeArtifactReviewInput } from "../src/native-artifact-review-provider.js";
import { formatUiUxProMaxContext, materializeUiUxProMaxLicense } from "../src/ui-ux-pro-max.js";
import { generateNativeArtifact } from "../src/native-artifact-generation.js";
import { nativeGenerationOperations } from "../../../scripts/test-support/native-generation.js";
import { createStructuredWorkflowProviders } from "../src/workflow-structured-provider.js";
import { sceneAppearanceFixture } from "./fixtures/native-scene-appearance.js";

const input: PrototypeGenerationInput = {
  kind: "architecture",
  prototypeId: "copilot-artifact",
  intent: "Show the browser, server, and database",
  now: "2026-09-13T00:00:00.000Z",
};

test("Copilot workflow lists submit bounded values in an isolated account session", async () => {
  const sdk = mockSdk(); sdk.automatePlan = false; sdk.enforcePermissions = true;
  sdk.onSend = async () => {
    const permission = sdk.configuration!.onPermissionRequest!;
    for (const request of [
      { kind: "url", url: "https://example.com", intention: "Unrequested search" },
      { kind: "read", path: "private.txt" },
      { kind: "custom-tool", toolName: "submit_canvas_workflow_result", toolDescription: "Submit", managedApprovalRequired: true },
    ]) assert.equal((await permission(request as PermissionRequest, { sessionId: sdk.session.sessionId })).kind, "reject");
    await sdk.invoke("submit_canvas_workflow_result", { items: ["Review keyboard navigation", "Preserve supplied copy"] });
    return undefined;
  };
  const providers = createStructuredWorkflowProviders(createCopilotWorkflowModel(options(sdk)));
  assert.deepEqual(await providers.listProvider.generate({ prompt: "Prepare release tasks", context: ["Keep existing copy"], maxItems: 3, signal: new AbortController().signal }), {
    providerId: "github-copilot", mode: "live", items: ["Review keyboard navigation", "Preserve supplied copy"],
  });
  assert.deepEqual(sdk.configuration?.availableTools, ["submit_canvas_workflow_result"]);
  assert.deepEqual(sdk.configuration?.mcpServers, {});
  assert.equal(sdk.configuration?.enableConfigDiscovery, false);
  assert.equal(sdk.configuration?.enableSkills, false);
  assert.match(sdk.messages[0]!.prompt, /Keep existing copy/);
  assert.equal(sdk.clientOptions?.useLoggedInUser, false);
  await assertCleaned(sdk);
});

test("Copilot workflow tables repair rejected citations without accepting text-only answers", async () => {
  const sdk = mockSdk(); sdk.automatePlan = false;
  sdk.onSend = async () => {
    await sdk.invoke("submit_canvas_workflow_result", { columns: ["Task", "Owner"], rows: [{ values: ["Keyboard review", "Lin"], sourceUrls: sdk.messages.length === 1 ? ["https://invented.example"] : [] }] });
    return assistant('{"columns":["Unsubmitted"],"rows":[]}');
  };
  const providers = createStructuredWorkflowProviders(createCopilotWorkflowModel(options(sdk)));
  const result = await providers.tableProvider.generate({ prompt: "Organize tasks", context: ["Keyboard review belongs to Lin"], columns: ["Task", "Owner"], manualRows: [], maxRows: 3, webSearch: false, signal: new AbortController().signal });
  assert.deepEqual(result.rows, [{ values: ["Keyboard review", "Lin"], sourceUrls: [] }]);
  assert.deepEqual(result.sources, []); assert.equal(result.webSearchUsed, false);
  assert.equal(sdk.messages.length, 2); assert.equal(sdk.calls.filter(call => call === "create").length, 1);
  await assertCleaned(sdk);
});

test("Copilot workflow cancellation cleans the session and text-only output never becomes success", async () => {
  for (const cancel of [false, true]) {
    const sdk = mockSdk(), controller = new AbortController(); sdk.automatePlan = false;
    sdk.onSend = async () => { if (cancel) controller.abort(); return assistant('{"items":["Not submitted"]}'); };
    const providers = createStructuredWorkflowProviders(createCopilotWorkflowModel(options(sdk)));
    await assert.rejects(providers.listProvider.generate({ prompt: "Tasks", context: [], maxItems: 2, signal: controller.signal }), error => {
      const details = generationFailureDetails(error);
      assert.equal(details.code, cancel ? "generation_cancelled" : "generation_artifact_invalid");
      if (!cancel) assert.equal(details.diagnostic?.operation, "workflow_submit");
      return true;
    });
    await assertCleaned(sdk);
  }
});

test("Copilot native edits submit scoped domain operations through the selected account session", async () => {
  const sdk = mockSdk(); sdk.automatePlan = false; sdk.enforcePermissions = true;
  sdk.onSend = async () => { await sdk.invoke("submit_canvas_native_edit", { summary: "Changed exposure", operationsJson: JSON.stringify([{ type: "setEnvironment", patch: { exposure: 2 } }]) }); return undefined; };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).editNative({
    document: { schemaVersion: 1, kind: "scene", prototypeId: "native", name: "Scene", createdAt: input.now, updatedAt: input.now, content: createEmptyDocument() },
    originalDocument: { ...nativeInput().document, name: "Original saved facts" },
    editScope: { scope: "document", pageId: "", objectIds: [] }, intent: "Increase exposure", now: input.now,
  });
  assert.equal(result.providerId, "github-copilot"); assert.equal(result.document.kind, "scene"); assert.equal(result.document.content.scene.environment.exposure, 2);
  assert.deepEqual(sdk.configuration?.availableTools, ["submit_canvas_native_edit"]);
  assert.equal(sdk.configuration?.enableConfigDiscovery, false);
  assert.equal(sdk.messages.length, 1);
  assert.match(sdk.configuration?.systemMessage?.content ?? "", /submit_canvas_native_edit/);
  assert.match(sdk.configuration?.systemMessage?.content ?? "", /A generated or rejected candidate cannot corroborate its own claims/);
  assert.match(JSON.stringify(sdk.messages), /Original saved facts/);
  assert.doesNotMatch(sdk.configuration?.systemMessage?.content ?? "", /Return only/);
  await assertCleaned(sdk);
});

function nativeInput(): NativeArtifactEditInput {
  return { document: { schemaVersion: 1, kind: "scene", prototypeId: "native", name: "Private scene", createdAt: input.now, updatedAt: input.now, content: createEmptyDocument() },
    editScope: { scope: "document", pageId: "", objectIds: [] }, intent: "private-user-prompt", now: input.now };
}

test("Copilot validates indexed operation repair in the same pinned submission session", async () => {
  const sdk = mockSdk(); sdk.automatePlan = false; sdk.enforcePermissions = true;
  const request = { ...nativeInput(), rejectedEdit: { operationsJson: JSON.stringify([
    { type: "setEnvironment", patch: { background: "#abcdef" } }, { type: "setEnvironment", patch: { exposure: -1 } },
  ]) } };
  sdk.onSend = async () => {
    const raw = sdk.messages.length === 1 ? [{ type: "setEnvironment", patch: { exposure: 1.2 } }]
      : { replaceRejectedOperations: [{ index: 1, operations: [{ type: "setEnvironment", patch: { exposure: 1.2 } }] }] };
    const result = await sdk.invoke("submit_canvas_native_edit", { summary: "Correct exposure", operationsJson: JSON.stringify(raw) });
    assert.equal((result as { resultType: string }).resultType, sdk.messages.length === 1 ? "failure" : "success");
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).editNative(request);
  assert.match(sdk.messages[0]!.prompt, /Operation replacement mode is required/);
  assert.match(sdk.configuration?.systemMessage?.content ?? "", /replaceRejectedOperations/);
  assert.equal(result.document.kind, "scene"); assert.equal(result.document.content.scene.environment.background, "#abcdef");
  assert.equal(result.document.content.scene.environment.exposure, 1.2);
  assert.equal(sdk.messages.length, 2); assert.equal(sdk.calls.filter(call => call === "create").length, 1);
  await assertCleaned(sdk);
});

test("Copilot reads verified embedded appearance before the native submission session", async () => {
  const fixture = await sceneAppearanceFixture(), sdk = mockSdk();
  let reads = 0;
  sdk.onSend = async prompt => {
    assert.equal(reads, 1); assert.match(prompt, /"baseColorSrgb":"#303332"/);
    assert.match(prompt, /"primitiveMaterials":\[0,1\]/);
    await sdk.invoke("submit_canvas_native_edit", { summary: "Changed exposure", operationsJson: '[{"type":"setEnvironment","patch":{"exposure":2}}]' });
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).editNative({ ...fixture.input, readResource: async () => { reads++; return fixture.bytes; } });
  assert.equal(result.document.kind, "scene"); assert.equal(result.document.content.scene.environment.exposure, 2);
  assert.deepEqual(result.document.content.scene.assets, fixture.document.content.scene.assets);
  await assertCleaned(sdk);
});

test("Copilot appearance-read failures stop before inference and clean up its owned runtime", async () => {
  const fixture = await sceneAppearanceFixture(), sdk = mockSdk();
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).editNative({ ...fixture.input,
    readResource: async () => { throw new Error("Private storage failure"); },
  }), { code: "generation_native_resource_unavailable" });
  assert.equal(sdk.messages.length, 0); assert.equal(sdk.calls.includes("create"), false);
  await assertCleaned(sdk, false);
});

test("Copilot stops resource staging failures without a repair turn or repeated uploads", async () => {
  const sdk = mockSdk(); let uploads = 0;
  // Exercise actual GLB admission without spending this storage-failure test's
  // model deadline on procedural textures (covered by quality/persistence tests).
  const submission = { summary: "Create a product", operationsJson: JSON.stringify([{ type: "createQualityObject", alias: "product", name: "Product", parts: [{ key: "body", geometry: { type: "rounded-box", size: [.1, .2, .1], radius: .005 }, material: { preset: "plastic" } }] }]) };
  sdk.onSend = async () => {
    await sdk.invoke("submit_canvas_native_edit", submission);
    await sdk.invoke("submit_canvas_native_edit", submission);
    return undefined;
  };
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).editNative({ ...nativeInput(), async stageResource() { uploads++; throw new Error("private storage diagnostic"); } }), { code: "generation_native_resource_unavailable" });
  assert.equal(uploads, 1); assert.equal(sdk.messages.length, 1); await assertCleaned(sdk);
});

function nativeReviewInput(): NativeArtifactReviewInput {
  return { document: nativeInput().document, intent: "Show the complete room", selection: { kind: "scene", viewId: "default" },
    image: { mediaType: "image/png", base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6lWQAAAAASUVORK5CYII=", width: 1, height: 1 } };
}

for (const review of [false, true]) test(`native ${review ? "review" : "edit"} permission admits only its own tool and preserves managed approval`, async () => {
  const sdk = mockSdk(); sdk.enforcePermissions = true;
  const name = review ? "submit_canvas_native_review" : "submit_canvas_native_edit";
  sdk.onSend = async () => {
    const permission = sdk.configuration!.onPermissionRequest!;
    const own: PermissionRequest = { kind: "custom-tool", toolName: name, toolDescription: "Native submission" };
    const invoke = (request: PermissionRequest) => permission(request, { sessionId: sdk.session.sessionId });
    assert.deepEqual(await invoke(own), { kind: "approve-once" });
    for (const request of [{ ...own, toolName: review ? "submit_canvas_native_edit" : "submit_canvas_native_review" },
      { ...own, managedApprovalRequired: true }, { ...own, requestSandboxBypass: true },
      { kind: "read", path: "private.txt" }, { kind: "write", fileName: "private.txt", diff: "" },
      { kind: "url", url: "https://example.com", intention: "Unrelated access" }]) {
      assert.equal((await invoke(request as PermissionRequest)).kind, "reject");
    }
    await sdk.invoke(name, review ? { approved: false, feedback: "A wall occludes the room." }
      : { summary: "Changed exposure", operationsJson: '[{"type":"setEnvironment","patch":{"exposure":2}}]' });
    return undefined;
  };
  const provider = new CopilotPrototypeGenerationProvider(options(sdk));
  if (review) assert.equal((await provider.reviewNative(nativeReviewInput())).approved, false);
  else assert.equal((await provider.editNative(nativeInput())).providerId, "github-copilot");
  await assertCleaned(sdk);
});

for (const approved of [false, true]) test(`native managed approval uses the actual user ${approved ? "approval" : "denial"}`, async () => {
  const sdk = mockSdk();
  let questions = 0;
  sdk.onSend = async () => {
    const permission = await sdk.configuration!.onPermissionRequest!({ kind: "custom-tool", toolName: "submit_canvas_native_edit", toolDescription: "Native submission", managedApprovalRequired: true }, { sessionId: sdk.session.sessionId });
    assert.equal(permission.kind, approved ? "approve-once" : "reject");
    if (permission.kind === "approve-once") {
      assert.equal(permission.approvedInteractively, true);
      await sdk.invoke("submit_canvas_native_edit", { summary: "Changed exposure", operationsJson: '[{"type":"setEnvironment","patch":{"exposure":2}}]' });
    }
    return undefined;
  };
  const operation = new CopilotPrototypeGenerationProvider(options(sdk)).editNative({ ...nativeInput(), onInteraction: async request => {
    questions++; assert.equal(request.kind, "permission"); return { kind: "permission", approved };
  } });
  if (approved) await operation;
  else await assert.rejects(operation, (error: unknown) => error instanceof GenerationFailure && error.code === "generation_artifact_missing");
  assert.equal(questions, 1, "A declined approval must not be requested again by the repair turn.");
  await assertCleaned(sdk);
});

for (const rejected of [false, true]) test(`Copilot repairs a native ${rejected ? "rejected submission" : "text-only answer"} in the same pinned session`, async () => {
  const sdk = mockSdk();
  const request = nativeInput(), original = structuredClone(request.document);
  const valid = { summary: "Changed exposure", operationsJson: '[{"type":"setEnvironment","patch":{"exposure":2}}]' };
  sdk.onSend = async prompt => {
    if (sdk.messages.length === 1) {
      if (rejected) await sdk.invoke("submit_canvas_native_edit", { ...valid, operationsJson: "not-json" });
      return assistant(JSON.stringify(valid));
    }
    assert.match(prompt, /submit_canvas_native_edit/);
    assert.match(prompt, /same pinned document/);
    if (rejected) assert.match(prompt, /invalid_operations_json/);
    await sdk.invoke("submit_canvas_native_edit", valid);
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).editNative(request);
  assert.equal(result.document.kind, "scene");
  assert.equal(result.document.content.scene.environment.exposure, 2);
  assert.deepEqual(request.document, original);
  assert.equal(sdk.messages.length, 2);
  assert.equal(sdk.calls.filter(call => call === "create").length, 1);
  await assertCleaned(sdk);
});

for (const kind of ["scene", "poster"] as const) test(`recovered Copilot ${kind} generation checkpoints validated native content before rendering`, async () => {
  const sdk = mockSdk(); sdk.enforcePermissions = true;
  const valid = { summary: "Controlled native generation fixture", operationsJson: JSON.stringify(nativeGenerationOperations(kind)) };
  sdk.onSend = async () => {
    if (sdk.messages.length === 1) return assistant(JSON.stringify(valid));
    await sdk.invoke("submit_canvas_native_edit", valid);
    return undefined;
  };
  let saved: PrototypeGenerationCheckpoint | undefined;
  const provider = new CopilotPrototypeGenerationProvider(options(sdk));
  const result = await generateNativeArtifact(provider, { ...input, kind,
    onCheckpoint: async checkpoint => { saved = checkpoint; },
    reviewer: { async review(document) {
      assert.deepEqual(saved?.nativeDocument, document);
      assert.equal(document.kind, kind);
      return { approved: true, renderApproved: true, qualityApproved: true, feedback: "Controlled renderer/reviewer fixture." };
    } },
  });
  assert.equal(sdk.messages.length, 2);
  assert.equal(result.document.kind, kind);
  assert.equal(result.document.prototypeId, input.prototypeId);
  assert.ok(result.progress.steps.every(step => step.status === "complete"));
  assert.deepEqual(saved?.nativeDocument, result.document);
  await assertCleaned(sdk);
});

test("native repair never accepts text as a validated submission or erases an earlier validation failure", async () => {
  const sdk = mockSdk();
  sdk.onSend = async () => {
    if (sdk.messages.length === 1) await sdk.invoke("submit_canvas_native_edit", { summary: "private-summary", operationsJson: "private-invalid-json" });
    return assistant('{"summary":"Unsubmitted","operationsJson":"[]"}');
  };
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).editNative(nativeInput()), (error: unknown) => {
    const details = generationFailureDetails(error);
    assert.equal(details.code, "generation_artifact_invalid");
    assert.equal(details.diagnostic?.validationCode, "invalid_operations_json");
    assert.equal(details.diagnostic?.attempt, 1);
    assert.doesNotMatch(JSON.stringify(details), /private-/);
    return true;
  });
  assert.equal(sdk.messages.length, 2);
  await assertCleaned(sdk);
});

for (const cancel of [false, true]) test(`native repair shares the original ${cancel ? "cancellation signal" : "timeout budget"}`, async context => {
  context.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const sdk = mockSdk(), controller = new AbortController();
  sdk.onSend = async () => {
    if (sdk.messages.length === 1) {
      context.mock.timers.tick(1_500);
      return undefined;
    }
    if (cancel) controller.abort();
    else context.mock.timers.tick(501);
    return new Promise(() => {});
  };
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).editNative({ ...nativeInput(), signal: controller.signal }),
    (error: unknown) => error instanceof GenerationFailure && error.code === (cancel ? "generation_cancelled" : "generation_timeout"));
  assert.equal(sdk.messages.length, 2);
  await assertCleaned(sdk);
});

test("Copilot Scene planning exposes only structured submission, never the research tools", async () => {
  const sdk = mockSdk(); sdk.automatePlan = false; sdk.enforcePermissions = true;
  const decision = { action: "search", subject: "LACK 304.499.08" };
  sdk.onSend = async prompt => {
    assert.match(prompt, /private project context/);
    await sdk.invoke("submit_canvas_workflow_result", { decision }); return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).planScene({ intent: "Search LACK 304.499.08", context: "private project context", version: 1,
    signal: new AbortController().signal, search: "required", references: [] });
  assert.deepEqual(result, decision); assert.deepEqual(sdk.configuration?.availableTools, ["submit_canvas_workflow_result"]);
  assert.equal(sdk.configuration?.enableSkills, false); await assertCleaned(sdk);
});

test("Copilot Scene research isolates one approved read-only query, verifies tool annotations and refuses assistant-supplied sources", async () => {
  const subject = "LACK 304.499.08";
  const source = { title: "Controlled reference", url: "https://catalog.example.com/table" };
  for (const success of [true, false]) {
    const sdk = mockSdk(); sdk.automatePlan = false;
    sdk.onSend = async prompt => {
      assert.match(prompt, /LACK 304.499.08/);
      const config = sdk.configuration!, sessionId = sdk.session.sessionId;
      const permission = { kind: "mcp" as const, serverName: "github-mcp-server", toolName: "web_search", toolTitle: "Search the web", readOnly: true };
      assert.equal((await config.onPermissionRequest!({ ...permission, serverName: "unrelated" }, { sessionId })).kind, "reject");
      assert.equal((await config.onPermissionRequest!({ ...permission, readOnly: false }, { sessionId })).kind, "reject");
      assert.equal((await config.onPermissionRequest!({ ...permission, toolName: "web_fetch" }, { sessionId })).kind, "reject");
      assert.equal((await config.onPermissionRequest!({ ...permission, managedApprovalRequired: true }, { sessionId })).kind, success ? "approve-once" : "reject");
      const hook = (toolName: string) => config.hooks!.onPreToolUse!({ toolName, toolArgs: { query: "arbitrary private request" }, sessionId, timestamp: new Date(), workingDirectory: config.workingDirectory! }, { sessionId });
      assert.equal((await hook("view"))?.permissionDecision, "deny");
      assert.deepEqual((await hook("web_search"))?.modifiedArgs, { query: `${subject} official specifications assembled dimensions assembly drawing` });
      assert.equal((await hook("web_search"))?.permissionDecision, "deny");
      sdk.search(true, JSON.stringify({ text: { value: "Wrong query.", annotations: [{ url_citation: source }] } }));
      sdk.search(success, JSON.stringify({ text: { value: "Width 550 mm.", annotations: [{ url_citation: source }] } }), prompt);
      return undefined;
    };
    const request = new CopilotPrototypeGenerationProvider(options(sdk)).researchScene({ subject, signal: new AbortController().signal, interactiveApproval: success });
    if (success) assert.deepEqual(await request, [{ ...source, excerpt: "Width 550 mm." }]);
    else await assert.rejects(request, (error: unknown) => error instanceof GenerationFailure && error.code === "generation_web_search_incomplete");
    assert.deepEqual(sdk.configuration?.availableTools, ["mcp:web_search"]); assert.equal(sdk.configuration?.enableHostGitOperations, false);
    assert.equal(sdk.configuration?.enableSkills, false); assert.deepEqual(sdk.configuration?.tools, []);
    await assertCleaned(sdk);
  }
});

test("Copilot native image review receives the real PNG and exposes only its review submission tool", async () => {
  const sdk = mockSdk(); sdk.automatePlan = false; sdk.enforcePermissions = true;
  sdk.onSend = async prompt => {
    assert.match(prompt, /Show the complete room/);
    await sdk.invoke("submit_canvas_native_review", { approved: false, feedback: "The room is clipped at the left edge." }); return undefined;
  };
  const request = nativeReviewInput();
  request.originalDocument = { ...request.document, name: "Original saved facts" };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).reviewNative(request);
  assert.equal(result.approved, false); assert.match(result.feedback, /clipped/);
  assert.deepEqual(sdk.messages[0]?.attachments, [{ type: "blob", data: request.image.base64, mimeType: "image/png", displayName: "Rendered default view" }]);
  assert.deepEqual(sdk.configuration?.availableTools, ["submit_canvas_native_review"]);
  assert.equal(sdk.configuration?.enableConfigDiscovery, false);
  assert.equal(sdk.messages.length, 1);
  assert.match(sdk.configuration?.systemMessage?.content ?? "", /submit_canvas_native_review/);
  assert.match(sdk.configuration?.systemMessage?.content ?? "", /Inspect every visible factual assertion/);
  assert.match(JSON.stringify(sdk.messages), /Original saved facts/);
  assert.doesNotMatch(sdk.configuration?.systemMessage?.content ?? "", /Return only/);
  await assertCleaned(sdk);
});

for (const malformed of [false, true]) test(`Copilot repairs ${malformed ? "invalid" : "unsubmitted"} native image review without assuming approval`, async () => {
  const sdk = mockSdk();
  sdk.onSend = async prompt => {
    if (sdk.messages.length === 1) {
      if (malformed) await sdk.invoke("submit_canvas_native_review", { approved: true, feedback: " " });
      return assistant('{"approved":true,"feedback":"Not submitted"}');
    }
    assert.match(prompt, /submit_canvas_native_review/);
    await sdk.invoke("submit_canvas_native_review", { approved: false, feedback: "The left wall hides the seating." });
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).reviewNative(nativeReviewInput());
  assert.equal(result.approved, false);
  assert.equal(result.feedback, "The left wall hides the seating.");
  assert.equal(sdk.messages.length, 2);
  assert.equal(sdk.calls.filter(call => call === "create").length, 1);
  await assertCleaned(sdk);
});

test("Copilot native review with malformed output or an idle session cannot approve the candidate", async () => {
  for (const malformed of [false, true]) {
    const sdk = mockSdk(); sdk.automatePlan = false;
    sdk.onSend = async () => { if (malformed) await sdk.invoke("submit_canvas_native_review", { approved: true, feedback: " " }); return undefined; };
    await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).reviewNative(nativeReviewInput()),
      (error: unknown) => error instanceof GenerationFailure && error.code === "generation_native_quality_unavailable");
    assert.equal(sdk.messages.length, 2);
    await assertCleaned(sdk);
  }
});

test("Copilot native generation distinguishes an idle session with no submission from a session error", async () => {
  const sdk = mockSdk();
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).editNative(nativeInput()), (error: unknown) => {
    const { code, diagnostic } = generationFailureDetails(error);
    assert.equal(code, "generation_artifact_missing");
    assert.equal(diagnostic?.stage, "artifact_validation");
    assert.equal(diagnostic?.operation, "native_submit");
    assert.equal(diagnostic?.errorCategory, "missing_artifact");
    assert.equal(diagnostic?.model, "test-model");
    assert.equal(diagnostic?.timeoutMs, 2_000);
    return true;
  });
  assert.equal(sdk.messages.length, 2);
  await assertCleaned(sdk);
});

for (const [raw, validationCode] of [
  [{ secret: "private-provider-response" }, "invalid_envelope"],
  [{ summary: "private-summary", operationsJson: "private-invalid-json" }, "invalid_operations_json"],
  [{ summary: "private-summary", operationsJson: '[{"type":"private-invalid-operation"}]' }, "invalid_operations"],
] as const) test(`Copilot retains ${validationCode} when the SDK consumes a rejected native tool result`, async () => {
  const sdk = mockSdk();
  sdk.onSend = async () => {
    const result = await sdk.invoke("submit_canvas_native_edit", raw);
    assert.equal((result as { resultType: string }).resultType, "failure");
    assert.doesNotMatch(JSON.stringify(result), /private-/);
    return undefined;
  };
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).editNative(nativeInput()), (error: unknown) => {
    const details = generationFailureDetails(error);
    assert.equal(details.code, "generation_artifact_invalid");
    assert.equal(details.diagnostic?.stage, "artifact_validation");
    assert.equal(details.diagnostic?.operation, "native_validate");
    assert.equal(details.diagnostic?.errorCategory, "validation");
    assert.equal(details.diagnostic?.validationCode, validationCode);
    assert.equal(details.diagnostic?.attempt, 2);
    assert.equal(details.diagnostic?.model, "test-model");
    assert.doesNotMatch(JSON.stringify(details), /private-|stack|cause/);
    return true;
  });
  await assertCleaned(sdk);
});

test("Copilot still accepts a valid native correction after a rejected operation batch", async () => {
  const sdk = mockSdk();
  sdk.onSend = async () => {
    await sdk.invoke("submit_canvas_native_edit", { summary: "private", operationsJson: "not-json" });
    await sdk.invoke("submit_canvas_native_edit", { summary: "Updated exposure", operationsJson: '[{"type":"setEnvironment","patch":{"exposure":2}}]' });
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).editNative(nativeInput());
  assert.equal(result.document.kind, "scene");
  assert.equal(result.document.content.scene.environment.exposure, 2);
  await assertCleaned(sdk);
});

for (const phase of ["authentication", "startup"] as const) test(`Copilot native generation retains ${phase} diagnostics`, async () => {
  const sdk = mockSdk();
  const fail = async (): Promise<never> => { throw new Error("private-token private-provider-response"); };
  if (phase === "startup") sdk.client.start = fail;
  await assert.rejects(new CopilotPrototypeGenerationProvider({ ...options(sdk), ...(phase === "authentication" ? { tokenProvider: fail } : {}) }).editNative(nativeInput()), (error: unknown) => {
    const details = generationFailureDetails(error);
    assert.equal(details.diagnostic?.stage, phase);
    assert.equal(details.diagnostic?.operation, phase === "authentication" ? "token_read" : "client_start");
    assert.equal(details.diagnostic?.model, "test-model");
    assert.doesNotMatch(JSON.stringify(details), /private-/);
    return true;
  });
  if (phase === "startup") await assertCleaned(sdk, false);
});

for (const cancel of [false, true]) test(`Copilot native ${cancel ? "cancellation" : "timeout"} retains the active operation`, async context => {
  context.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const sdk = mockSdk();
  const controller = new AbortController();
  sdk.onSend = async () => {
    if (cancel) controller.abort(new Error("private-abort-reason"));
    else context.mock.timers.tick(2_001);
    return new Promise(() => {});
  };
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).editNative({ ...nativeInput(), signal: controller.signal }), (error: unknown) => {
    const details = generationFailureDetails(error);
    assert.equal(details.code, cancel ? "generation_cancelled" : "generation_timeout");
    assert.equal(details.diagnostic?.errorCategory, cancel ? "cancelled" : "timeout");
    assert.equal(details.diagnostic?.stage, "session");
    assert.equal(details.diagnostic?.operation, "session_send");
    assert.equal(details.diagnostic?.model, "test-model");
    assert.doesNotMatch(JSON.stringify(details), /private-/);
    return true;
  });
  await assertCleaned(sdk);
});

for (const native of [true, false]) test(`Copilot ${native ? "native" : "planned"} generation preserves structured session errors without payloads`, async () => {
  const sdk = mockSdk();
  sdk.session.send = async () => {
    sdk.emit({ id: "private-event-id", timestamp: input.now, parentId: null, type: "session.error", data: {
      errorType: "rate_limit", errorCode: "user_model_rate_limited", statusCode: 429, message: "private-provider-response", stack: "private-stack", providerCallId: "private-call", serviceRequestId: "private-request", url: "https://private.test/?token=secret",
    } });
    return new Promise(() => {});
  };
  const provider = new CopilotPrototypeGenerationProvider(options(sdk));
  await assert.rejects(native ? provider.editNative(nativeInput()) : provider.generate(input), (error: unknown) => {
    const details = generationFailureDetails(error);
    assert.equal(details.code, "generation_session_failed");
    assert.equal(details.diagnostic?.stage, native ? "session" : "planning");
    assert.equal(details.diagnostic?.operation, "session_event");
    assert.equal(details.diagnostic?.errorCategory, "rate_limit");
    assert.equal(details.diagnostic?.providerErrorCode, "user_model_rate_limited");
    assert.equal(details.diagnostic?.httpStatus, 429);
    assert.equal(details.diagnostic?.model, "test-model");
    assert.doesNotMatch(JSON.stringify(details), /private-|secret|stack|cause/);
    return true;
  });
  await assertCleaned(sdk);
});

for (const operation of ["session_create", "session_send"] as const) test(`Copilot native diagnostics distinguish ${operation} transport failure`, async () => {
  const sdk = mockSdk();
  const fail = async (): Promise<never> => { throw new Error("private-outer-error", { cause: Object.assign(new Error("private-inner-error"), { code: "ECONNRESET" }) }); };
  if (operation === "session_create") sdk.client.createSession = fail;
  else sdk.session.send = fail;
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).editNative(nativeInput()), (error: unknown) => {
    const details = generationFailureDetails(error);
    assert.equal(details.diagnostic?.operation, operation);
    assert.equal(details.diagnostic?.errorCategory, "transport");
    assert.equal(details.diagnostic?.providerErrorCode, "ECONNRESET");
    assert.equal(details.diagnostic?.model, "test-model");
    assert.doesNotMatch(JSON.stringify(details), /private-|stack|cause/);
    return true;
  });
  await assertCleaned(sdk, operation !== "session_create");
});

test("Copilot research plans produce native HTML and repair missing source dependencies", async () => {
  const sdk = mockSdk();
  sdk.tasks = [{ label: "Research accessible booking patterns", kind: "web-search" }, { label: "Build the responsive booking flow", kind: "artifact" }];
  sdk.onTask = async () => {
    sdk.search();
    const catalog = await readFile(join(sdk.configuration!.workingDirectory!, "icon-catalog.txt"), "utf8");
    assert.match(catalog, /^stethoscope$/mu, "the full icon catalog must be discoverable before page creation");
    assert.match(catalog, /^train-front$/mu);
    const designContext = await readFile(join(sdk.configuration!.workingDirectory!, "design-context.md"), "utf8");
    assert.equal(designContext, formatUiUxProMaxContext([htmlAppDesignFixture.visualDirection, htmlAppDesignFixture.audience, htmlAppDesignFixture.primaryTask].join("\n"), { preserveExistingDesign: false }));
    await sdk.invoke("plan_canvas_pages", { pages: [{ id: "booking", title: "Booking", entrypoint: "index.html" }] });
  };
  const snapshots: PrototypeGenerationProgress[] = [];
  let submissions = 0;
  const fixture = htmlAppResponse();
  const invalid = structuredClone(fixture);
  invalid.files = invalid.files.filter((file) => file.path !== "styles.css");
  sdk.onSend = async () => {
    if (submissions === 0) {
      await writeFile(join(sdk.configuration!.workingDirectory!, "artifact.json"), JSON.stringify(fixture));
      await sdk.invoke("publish_canvas_page", { pageId: "booking", path: "artifact.json" });
    }
    await sdk.submit(++submissions === 1 ? invalid : fixture);
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, kind: "web", intent: "Book a community session", onProgress: (progress) => snapshots.push(progress) });
  assert.match(JSON.stringify(sdk.configuration?.systemMessage), /native HTML/);
  assert.match(JSON.stringify(sdk.configuration?.tools?.[0]?.parameters), /entrypoint/);
  assert.equal(submissions, 2);
  assert.match(sdk.prompts.at(-1)!, /styles.css/);
  assert.equal(result.document.kind, "html");
  assert.deepEqual(result.document.kind === "html" ? result.document.files : undefined, materializeUiUxProMaxLicense(fixture.files));
  assert.deepEqual(result.progress?.steps.map((step) => step.status), ["complete", "complete"]);
  assert.deepEqual(result.progress?.sources, [{ title: "docs.github.com", url: "https://docs.github.com/en/copilot/overview" }]);
  assert.deepEqual(snapshots.at(-1), result.progress);
  await assertCleaned(sdk);
});
const artifact = {
  name: "Service architecture",
  diagramType: "architecture",
  nodes: ["browser", "server", "database"].map((key, index) => ({ key, type: "box", label: key, x: index * 240, y: 40, width: 180, height: 80 })),
  nodeOrderKeys: ["browser", "server", "database"],
  edges: [
    { key: "request", sourceNodeKey: "browser", targetNodeKey: "server", kind: "flow", label: "HTTPS" },
    { key: "query", sourceNodeKey: "server", targetNodeKey: "database", kind: "flow", label: "SQL" },
  ],
  edgeOrderKeys: ["request", "query"],
};

function assistant(content: string): Awaited<ReturnType<CopilotSdkSession["sendAndWait"]>> {
  return { type: "assistant.message", data: { content } } as Awaited<ReturnType<CopilotSdkSession["sendAndWait"]>>;
}

function mockSdk() {
  const calls: string[] = [];
  const prompts: string[] = [];
  const messages: Parameters<CopilotSdkSession["send"]>[0][] = [];
  let clientOptions: CopilotClientOptions | undefined;
  let configuration: SessionConfig | undefined;
  const handlers = new Set<SessionEventHandler>();
  const emit = (event: SessionEvent) => { for (const handler of handlers) handler(event); };
  const respond: CopilotSdkSession["sendAndWait"] = async (message) => {
      messages.push(typeof message === "string" ? { prompt: message } : message);
      calls.push("send");
      const prompt = typeof message === "string" ? message : message.prompt;
      prompts.push(prompt);
      if (state.automatePlan && prompt.includes("Plan the request now.")) {
        await state.invoke("plan_canvas_tasks", { tasks: state.tasks });
        return undefined;
      }
      if (state.automateDesign && !state.designRecorded && prompt.includes("Execute only TODO") && configuration?.tools?.some(tool => tool.name === "plan_canvas_design")) {
        const planned = await state.invoke("plan_canvas_design", htmlAppDesignFixture) as { resultType: string };
        state.designRecorded = planned.resultType === "success";
      }
      if (state.automatePlan && /Task kind: (analyze|web-search)/u.test(prompt)) {
        const taskId = /TODO (task-\d+)/u.exec(prompt)?.[1];
        await state.onTask(taskId!);
        await state.invoke("complete_canvas_task", { taskId, summary: "Established the components and their relationships." });
        return undefined;
      }
      return await state.onSend(prompt);
  };
  const session: CopilotSdkSession = {
    sessionId: "isolated-session",
    sendAndWait: respond,
    send: async (message) => {
      assert.equal(handlers.size, 1, "Subscribe before sending each generation turn");
      const response = await respond(typeof message === "string" ? { prompt: message } : message);
      if (response !== undefined) emit(response);
      emit({ id: "idle", timestamp: input.now, parentId: null, type: "session.idle", ephemeral: true, data: {} });
      return "message-id";
    },
    on: (handler) => { handlers.add(handler); return () => { handlers.delete(handler); }; },
    abort: async () => { calls.push("abort"); },
    disconnect: async () => { calls.push("disconnect"); },
  };
  const client: CopilotSdkClient = {
    start: async () => { calls.push("start"); },
    createSession: async (value) => { calls.push("create"); configuration = value; return session; },
    stop: async () => { calls.push("stop"); return []; },
    forceStop: async () => { calls.push("forceStop"); },
    deleteSession: async (sessionId) => { assert.equal(sessionId, session.sessionId); calls.push("delete"); },
    listModels: async () => { calls.push("models"); return []; },
    ping: async () => ({ message: "", timestamp: input.now }),
  };
  const state = {
    calls,
    prompts,
    messages,
    client,
    session,
    emit,
    clearSessionListeners: () => handlers.clear(),
    get listenerCount() { return handlers.size; },
    automatePlan: true,
    enforcePermissions: false,
    automateDesign: true,
    designRecorded: false,
    tasks: [{ label: "Identify the browser, API, and database", kind: "analyze" }, { label: "Draw their request and data paths", kind: "artifact" }],
    onTask: async (_taskId: string) => { void _taskId; },
    get clientOptions() { return clientOptions; },
    get configuration() { return configuration; },
    onSend: async (_prompt: string): Promise<Awaited<ReturnType<CopilotSdkSession["sendAndWait"]>>> => { void _prompt; return undefined; },
    createClient: (options: CopilotClientOptions) => { clientOptions = options; return client; },
    invoke: async (name: string, value: unknown) => {
      const tool = configuration?.tools?.find((candidate) => candidate.name === name);
      assert.ok(tool?.handler);
      if (state.enforcePermissions) {
        const permission = await configuration?.onPermissionRequest?.({ kind: "custom-tool", toolName: name, toolCallId: "submit-1", toolDescription: tool.description ?? name }, { sessionId: session.sessionId });
        if (permission?.kind !== "approve-once") return { resultType: "failure", textResultForLlm: "The host denied permission to invoke the submission tool." };
      }
      return await tool.handler(value, { sessionId: session.sessionId, toolName: tool.name, toolCallId: "submit-1", arguments: value } as ToolInvocation);
    },
    submit: async (value: unknown) => state.invoke("submit_canvas_artifact", value),
    search: (success = true, content = JSON.stringify({ text: { annotations: [{ url_citation: { title: "docs.github.com", url: "https://docs.github.com/en/copilot/overview" } }] } }), query = "GitHub Copilot") => {
      configuration?.onEvent?.({ id: "search-start", timestamp: input.now, parentId: null, type: "tool.execution_start", data: { toolCallId: "search-1", toolName: "web_search", mcpServerName: "github-mcp-server", mcpToolName: "web_search", arguments: { query } } });
      configuration?.onEvent?.({ id: "search-complete", timestamp: input.now, parentId: "search-start", type: "tool.execution_complete", data: { toolCallId: "search-1", success, result: { content } } });
    },
  };
  return state;
}

function options(sdk: ReturnType<typeof mockSdk>) {
  return { tokenProvider: async () => "test-private-token", model: "test-model", timeoutMs: 2_000, createClient: sdk.createClient, createShellTools: (input: CopilotShellToolsOptions) => resolveCopilotShellTools({ ...input, environment: {} }, async () => false) };
}

async function assertCleaned(sdk: ReturnType<typeof mockSdk>, expectedSession = true): Promise<void> {
  assert.equal(sdk.listenerCount, 0);
  assert.ok(sdk.calls.includes("stop"));
  if (expectedSession) {
    assert.ok(sdk.calls.includes("disconnect"));
    assert.ok(sdk.calls.includes("delete"));
  }
  assert.ok(sdk.clientOptions?.baseDirectory);
  await assert.rejects(access(sdk.clientOptions.baseDirectory), { code: "ENOENT" });
}

for (const editing of [false, true]) test(`Copilot completes ${editing ? "a scoped file edit" : "file creation"} when production has no Docker or session pool`, async () => {
  const sdk = mockSdk();
  sdk.tasks = [{ label: "Prepare the requested editable graph", kind: "workspace" }, { label: "Submit the validated graph", kind: "artifact" }];
  const original = buildDocument(artifact, input);
  if (original.kind !== "diagram") throw new Error("Diagram required");
  original.sourceFiles = [{ path: "architecture.txt", content: "Retain this source exactly." }];
  const selectedId = original.nodeOrder[0]!;
  const edited = structuredClone(original);
  edited.nodes[selectedId]!.label = "Updated browser";
  sdk.onSend = async (prompt) => {
    const configuration = sdk.configuration!;
    const available = configuration.availableTools as string[];
    const excluded = configuration.excludedTools as string[];
    assert.ok(available.includes("builtin:create"));
    assert.ok(available.includes("mcp:web_search"));
    assert.ok(excluded.includes("builtin:bash"));
    assert.ok(excluded.includes("builtin:powershell"));
    assert.ok(!configuration.tools?.some((tool) => tool.name.includes("bash")));
    assert.ok(!available.some((name) => name.includes("bash")));
    assert.match(JSON.stringify(configuration.systemMessage), /Terminal execution is unavailable/);
    assert.doesNotMatch(JSON.stringify(configuration.systemMessage), /shell uses isolated Linux Bash/iu);
    const skill = await readFile(join(configuration.skillDirectories![0]!, "canvas-artifact", "SKILL.md"), "utf8");
    assert.doesNotMatch(skill, /canvas_\w*bash/);
    assert.match(skill, /Do not plan or claim terminal commands/);
    if (prompt.includes("Task kind: workspace")) {
      await writeFile(join(configuration.workingDirectory!, "artifact.json"), JSON.stringify(editing ? edited : artifact));
      if (!editing) await writeFile(join(configuration.workingDirectory!, "deliverables", "architecture.txt"), "Prepared without terminal execution.");
      configuration.onEvent?.({ id: "file-start", timestamp: input.now, parentId: null, type: "tool.execution_start", data: { toolCallId: "file-write", toolName: "create", arguments: { path: "artifact.json" } } });
      configuration.onEvent?.({ id: "file-end", timestamp: input.now, parentId: "file-start", type: "tool.execution_complete", data: { toolCallId: "file-write", success: true, result: { content: "File written." } } });
      assert.deepEqual(await sdk.invoke("complete_canvas_task", { taskId: "task-1", summary: "Prepared the editable graph and its source file." }), { resultType: "success", textResultForLlm: "Task result accepted. Wait for the application to start the next TODO." });
    } else {
      await sdk.invoke("validate_canvas_artifact", { path: "artifact.json" });
      assert.deepEqual(await sdk.invoke("submit_canvas_artifact_file", { path: "artifact.json" }), { resultType: "success", textResultForLlm: "Canvas artifact accepted." });
    }
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider({ ...options(sdk), createShellTools: (options) => resolveCopilotShellTools({ ...options, environment: { PATH: "", NODE_ENV: "production" } }) }).generate({ ...input, ...(editing ? { artifactEdit: { document: original, scope: "selection" as const, semanticObjectIds: [selectedId] } } : {}) });
  assert.equal(result.document.prototypeId, input.prototypeId);
  assert.deepEqual(result.progress?.steps.map((step) => step.status), ["complete", "complete"]);
  assert.deepEqual(result.document.sourceFiles, editing ? original.sourceFiles : [{ path: "architecture.txt", content: "Prepared without terminal execution." }]);
  if (editing) {
    assert.equal(result.document.kind === "diagram" ? result.document.nodes[selectedId]?.label : undefined, "Updated browser");
    assert.deepEqual(result.document.kind === "diagram" ? result.document.edges : undefined, original.edges);
  }
  await assertCleaned(sdk);
});

for (const backend of ["docker", "session-pool"] as const) test(`Copilot advertises terminal workflow when ${backend} is enabled`, async () => {
  const sdk = mockSdk();
  sdk.onSend = async () => {
    assert.ok((sdk.configuration?.availableTools as string[]).includes("canvas_bash"));
    assert.match(JSON.stringify(sdk.configuration?.systemMessage), /Shell uses isolated Linux Bash/);
    assert.match(await readFile(join(sdk.configuration!.skillDirectories![0]!, "canvas-artifact", "SKILL.md"), "utf8"), /Use canvas_bash/);
    await sdk.submit(artifact);
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider({ ...options(sdk), createShellTools: (options) => resolveCopilotShellTools({ ...options, environment: backend === "docker" ? {} : { CANVAS_COPILOT_SESSION_POOL_ENDPOINT: "https://pool.env.japaneast.azurecontainerapps.io" } }, async () => true) }).generate(input);
  assert.equal(result.document.prototypeId, input.prototypeId);
  await assertCleaned(sdk);
});

test("a failed Docker process launch does not discard an otherwise valid artifact", async () => {
  const sdk = mockSdk();
  sdk.onTask = async () => {
    const result = await sdk.invoke("canvas_bash", { command: "node --version" });
    assert.equal(typeof result === "object" && result !== null && "resultType" in result ? result.resultType : undefined, "failure");
  };
  sdk.onSend = async () => { assert.deepEqual(await sdk.submit(artifact), { resultType: "success", textResultForLlm: "Canvas artifact accepted." }); return undefined; };
  const result = await new CopilotPrototypeGenerationProvider({ ...options(sdk), createShellTools: async (options) => createCopilotShellTools({ ...options, environment: { PATH: "" } }) }).generate(input);
  assert.equal(result.document.prototypeId, input.prototypeId);
  assert.deepEqual(result.progress?.steps.map((step) => step.status), ["complete", "complete"]);
  await assertCleaned(sdk);
});

test("Copilot plans prompt-specific TODOs and executes them before submitting a validated graph", async () => {
  const sdk = mockSdk();
  sdk.onSend = async () => {
    await access(sdk.clientOptions!.baseDirectory!);
    assert.deepEqual(await sdk.submit(artifact), { resultType: "success", textResultForLlm: "Canvas artifact accepted." });
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, modelId: "test-model" });

  assert.equal(result.providerId, "github-copilot");
  assert.equal(result.document.kind, "diagram");
  if (result.document.kind !== "diagram") throw new Error("Expected diagram");
  assert.equal(result.document.nodeOrder.length, 3);
  assert.equal(result.document.edges[result.document.edgeOrder[0]!]!.sourceNodeId, "copilot-artifact:node:1");
  assert.equal(sdk.clientOptions?.mode, "empty");
  assert.equal(sdk.clientOptions?.gitHubToken, "test-private-token");
  assert.equal(sdk.clientOptions?.useLoggedInUser, false);
  assert.equal(sdk.clientOptions?.logLevel, "none");
  assert.equal(sdk.clientOptions?.env?.["GITHUB_TOKEN"], undefined);
  assert.equal(sdk.clientOptions?.env?.["GH_TOKEN"], undefined);
  assert.equal(sdk.clientOptions?.env?.["HOME"], join(sdk.clientOptions!.baseDirectory!, "runtime"));
  assert.equal(sdk.configuration?.model, "test-model");
  assert.equal(sdk.configuration?.workingDirectory, join(sdk.clientOptions!.baseDirectory!, "workspace"));
  assert.equal(sdk.configuration?.configDirectory, join(sdk.clientOptions!.baseDirectory!, "runtime"));
  assert.equal(sdk.configuration?.enableConfigDiscovery, false);
  const available = sdk.configuration?.availableTools as string[];
  for (const name of ["submit_canvas_artifact", "plan_canvas_tasks", "complete_canvas_task", "mcp:web_search", "builtin:web_fetch", "builtin:view", "builtin:task", "builtin:ask_user", "submit_canvas_artifact_file"]) assert.ok(available.includes(name), name);
  assert.ok(sdk.configuration?.githubMcpToolConfig?.additionalTools?.includes("get_file_contents"));
  assert.ok(sdk.configuration?.tools?.some((tool) => tool.name === "validate_canvas_artifact"));
  assert.equal(sdk.configuration?.tools?.[0]?.skipPermission, true);
  assert.equal(sdk.configuration?.tools?.[0]?.isTerminal, true);
  assert.deepEqual(sdk.configuration?.mcpServers, {});
  assert.deepEqual(sdk.configuration?.skillDirectories, [join(sdk.clientOptions!.baseDirectory!, "skills")]);
  assert.equal(sdk.configuration?.enableSkills, true);
  assert.deepEqual(sdk.configuration?.pluginDirectories, []);
  assert.deepEqual(sdk.configuration?.memory, { enabled: false });
  assert.match(sdk.prompts[0]!, /Show the browser, server, and database/);
  assert.deepEqual(sdk.calls, ["start", "create", "send", "send", "send", "disconnect", "delete", "stop"]);
  assert.deepEqual(result.progress?.steps.map((step) => step.status), ["complete", "complete"]);
  await assertCleaned(sdk);
});

test("Copilot workspace guidance resolves seeded files while parent-session and root paths remain denied", async () => {
  const sdk = mockSdk();
  sdk.onSend = async () => {
    const configuration = sdk.configuration!;
    const workspace = configuration.workingDirectory!;
    assert.equal(sdk.clientOptions?.workingDirectory, workspace);
    assert.equal(workspace, join(sdk.clientOptions!.baseDirectory!, "workspace"));
    const system = JSON.stringify(configuration.systemMessage);
    const skill = await readFile(join(configuration.skillDirectories![0]!, "canvas-artifact", "SKILL.md"), "utf8");
    const view = (path: string) => configuration.hooks!.onPreToolUse!({ toolName: "view", toolArgs: { path }, sessionId: sdk.session.sessionId, timestamp: new Date(), workingDirectory: workspace }, { sessionId: sdk.session.sessionId });
    for (const name of ["request.json", "context.md", "artifact.schema.json"]) {
      const alias = `/workspace/${name}`;
      assert.ok(system.includes(alias));
      assert.ok(skill.includes(alias));
      const decision = await view(alias);
      assert.notEqual(decision?.permissionDecision, "deny");
      const actualPath = (decision?.modifiedArgs as { path: string }).path;
      assert.equal(actualPath, join(workspace, name));
      await access(actualPath);
    }
    assert.match(system, /Relative file-tool paths resolve to this same artifact workspace/);
    for (const outside of [join(sdk.clientOptions!.baseDirectory!, "artifact.schema.json"), "/artifact.schema.json"]) {
      assert.equal((await view(outside))?.permissionDecision, "deny", outside);
    }
    await sdk.submit(artifact);
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate(input);
  assert.equal(result.document.prototypeId, input.prototypeId);
  await assertCleaned(sdk);
});

test("Copilot rejects a conflicting explicit model before reading credentials or starting a client", async () => {
  const sdk = mockSdk();
  let readToken = false;
  const provider = new CopilotPrototypeGenerationProvider({
    ...options(sdk),
    tokenProvider: async () => { readToken = true; return "test-private-token"; },
  });
  await assert.rejects(provider.generate({ ...input, modelId: "another-model" }), /model selected in the connection settings/);
  assert.equal(readToken, false);
  assert.deepEqual(sdk.calls, []);
  assert.equal(sdk.clientOptions, undefined);
});

test("Copilot streams ordered TODO snapshots and native search sources before the artifact", async () => {
  const sdk = mockSdk();
  sdk.tasks = [{ label: "Search official Copilot documentation", kind: "web-search" }, { label: "Diagram the documented Copilot request flow", kind: "artifact" }];
  const snapshots: PrototypeGenerationProgress[] = [];
  sdk.onTask = async () => {
    assert.equal(snapshots.at(-1)?.steps[0]?.status, "active");
    assert.equal(snapshots.at(-1)?.steps[1]?.status, "pending");
    sdk.search();
  };
  sdk.onSend = async () => {
    assert.equal(snapshots.at(-1)?.steps[0]?.status, "complete");
    assert.equal(snapshots.at(-1)?.steps[1]?.status, "active");
    await sdk.submit(artifact);
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, onProgress: (progress) => snapshots.push(progress) });
  assert.deepEqual(snapshots[0]?.steps, []);
  assert.deepEqual(snapshots[1]?.steps, sdk.tasks.map((task, index) => ({ id: `task-${index + 1}`, label: task.label, status: "pending" })));
  assert.deepEqual(result.progress?.sources, [{ title: "docs.github.com", url: "https://docs.github.com/en/copilot/overview" }]);
  assert.deepEqual(result.progress?.steps.map((step) => step.status), ["complete", "complete"]);
  assert.ok(snapshots.some((progress) => progress.sources.length === 1 && progress.steps[0]?.status === "active"));
  await assertCleaned(sdk);
});

test("Copilot streams bounded activity metadata during reasoning and large tool input generation", async (context) => {
  context.mock.timers.enable({ apis: ["Date"], now: Date.parse(input.now) });
  const sdk = mockSdk();
  const snapshots: PrototypeGenerationProgress[] = [];
  const event = { id: "activity", timestamp: input.now, parentId: null, ephemeral: true as const };
  const output = "private generated source ".repeat(50_000);
  let expectedCharacters = 0;
  sdk.onTask = async () => {
    assert.equal(sdk.configuration!.streaming, true);
    assert.equal(sdk.configuration!.includeSubAgentStreamingEvents, false);
    const emit = sdk.configuration!.onEvent!;
    const initialSnapshots = snapshots.length;
    context.mock.timers.tick(1_000);
    emit({ ...event, type: "assistant.reasoning_delta", data: { reasoningId: "reasoning", deltaContent: "private hidden reasoning" } });
    assert.equal(snapshots.length, initialSnapshots + 1);
    assert.deepEqual(snapshots.at(-1)?.activity, { state: "thinking", updatedAt: new Date().toISOString(), outputCharacters: 0 });

    emit({ ...event, type: "assistant.message_delta", data: { messageId: "message", deltaContent: "Starting" } });
    expectedCharacters += "Starting".length;
    assert.equal(snapshots.at(-1)?.activity?.state, "responding", "Activity changes are visible immediately");
    const beforeBurst = snapshots.length;
    for (let index = 0; index < 100; index += 1) {
      emit({ ...event, type: "assistant.tool_call_delta", data: { toolCallId: "write", toolName: "create", inputDelta: output } });
      expectedCharacters += output.length;
    }
    assert.equal(snapshots.length, beforeBurst, "Dense output must not emit or clone a progress snapshot per delta");
    context.mock.timers.tick(1_000);
    emit({ ...event, type: "assistant.tool_call_delta", data: { toolCallId: "write", inputDelta: " tail" } });
    expectedCharacters += " tail".length;
    assert.equal(snapshots.length, beforeBurst + 1);
    assert.equal(snapshots.at(-1)?.activity?.outputCharacters, expectedCharacters);

    emit({ ...event, type: "assistant.reasoning_delta", data: { reasoningId: "reasoning", deltaContent: "private hidden reasoning again" } });
    assert.equal(snapshots.at(-1)?.activity?.state, "thinking");
    assert.equal(snapshots.at(-1)?.activity?.outputCharacters, expectedCharacters);
    emit({ ...event, type: "tool.execution_start", data: { toolCallId: "write", toolName: "create", arguments: { private: "tool arguments" } } });
    assert.equal(snapshots.at(-1)?.activity?.state, "tool");
    emit({ ...event, type: "tool.execution_complete", data: { toolCallId: "write", success: true, result: { content: "private tool output" } } });
    assert.equal(snapshots.at(-1)?.activity?.state, "thinking");

    emit({ ...event, type: "assistant.message_delta", data: { messageId: "message", deltaContent: "Finishing" } });
    expectedCharacters += "Finishing".length;
    const beforeTail = snapshots.length;
    emit({ ...event, type: "assistant.tool_call_delta", data: { toolCallId: "write", inputDelta: " final tail" } });
    expectedCharacters += " final tail".length;
    emit({ ...event, agentId: "delegated", type: "assistant.message_delta", data: { messageId: "subagent-message", deltaContent: "private delegated output" } });
    assert.equal(snapshots.length, beforeTail);
  };
  sdk.onSend = async () => {
    assert.equal(snapshots.at(-1)?.activity?.outputCharacters, expectedCharacters, "The next TODO flushes all received output");
    await sdk.submit(artifact);
    sdk.configuration!.onEvent!({ ...event, type: "assistant.message_delta", data: { messageId: "final", deltaContent: "Final" } });
    expectedCharacters += "Final".length;
    const beforeCompletion = snapshots.length;
    sdk.configuration!.onEvent!({ ...event, type: "assistant.message_delta", data: { messageId: "final", deltaContent: " response tail" } });
    expectedCharacters += " response tail".length;
    assert.equal(snapshots.length, beforeCompletion);
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, onProgress: (progress) => snapshots.push(progress) });
  assert.equal(result.progress?.activity?.outputCharacters, expectedCharacters);
  assert.deepEqual(snapshots.at(-1), result.progress);
  assert.doesNotMatch(JSON.stringify(snapshots), /private/);
  const completedSnapshots = snapshots.length;
  context.mock.timers.tick(10_000);
  sdk.configuration!.onEvent!({ ...event, type: "assistant.message_delta", data: { messageId: "late", deltaContent: "late output" } });
  assert.equal(snapshots.length, completedSnapshots, "No delayed activity may be published after generation cleanup");
  await assertCleaned(sdk);
});

test("Copilot preserves different model-authored TODO labels for two intents (mock SDK)", async () => {
  const cases = [
    {
      kind: "architecture" as const,
      intent: "Show how a browser request reaches the API and database",
      tasks: [{ label: "Identify the browser, API, and database boundaries", kind: "analyze" }, { label: "Draw the request and query paths", kind: "artifact" }],
      output: artifact,
    },
    {
      kind: "web" as const,
      intent: "设计一个社区活动报名网站，包含活动详情和报名表单",
      tasks: [{ label: "梳理社区活动详情与报名所需信息", kind: "analyze" }, { label: "制作活动详情与报名表单页面", kind: "artifact" }],
      output: htmlAppResponse(),
    },
  ];
  for (const example of cases) {
    const sdk = mockSdk();
    sdk.tasks = example.tasks;
    const snapshots: PrototypeGenerationProgress[] = [];
    sdk.onSend = async () => {
      if (example.kind === "web") {
        await sdk.invoke("plan_canvas_pages", { pages: [{ id: "registration", title: "活动报名", entrypoint: "index.html" }] });
        await writeFile(join(sdk.configuration!.workingDirectory!, "artifact.json"), JSON.stringify(example.output));
        await sdk.invoke("publish_canvas_page", { pageId: "registration", path: "artifact.json" });
      }
      await sdk.submit(example.output);
      return undefined;
    };
    const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, kind: example.kind, intent: example.intent, onProgress: (progress) => snapshots.push(progress) });
    assert.ok(sdk.prompts[0]!.includes(example.intent));
    assert.deepEqual(snapshots[0]?.steps, []);
    assert.deepEqual(result.progress?.steps.map((step) => step.label), example.tasks.map((task) => task.label));
    assert.deepEqual(result.progress?.steps.map((step) => step.status), ["complete", "complete"]);
    await assertCleaned(sdk);
  }
});

test("Copilot continues after failed or empty searches without claiming verified research", async () => {
  for (const empty of [false, true]) {
    const sdk = mockSdk();
    sdk.tasks = [{ label: "Search current Copilot documentation", kind: "web-search" }, { label: "Draw the verified architecture", kind: "artifact" }];
    sdk.onTask = async () => { sdk.search(empty, empty ? "Search unavailable" : "https://docs.github.com/en/copilot"); };
    const snapshots: PrototypeGenerationProgress[] = [];
    sdk.onSend = async prompt => {
      if (prompt.includes("Task kind: artifact")) {
        assert.match(prompt, /Online information could not be verified/);
        assert.match(prompt, /Do not invent missing sources/);
        await sdk.submit(artifact);
      } else assert.equal((await sdk.invoke("complete_canvas_task", { taskId: "task-1", summary: "Remembered facts" }) as { resultType: string }).resultType, "failure");
      return undefined;
    };
    const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, onProgress: (progress) => snapshots.push(progress) });
    assert.equal(result.document.kind, "diagram");
    assert.deepEqual(snapshots.at(-1)?.steps.map((step) => step.status), ["skipped", "complete"]);
    assert.deepEqual(snapshots.at(-1)?.sources, []);
    assert.equal(result.progress?.warnings?.[0]?.code, "generation_web_search_incomplete");
    await assertCleaned(sdk);
  }
});

test("Copilot permits selected GitHub research while rejecting writes and unrelated MCP servers", async () => {
  const sdk = mockSdk();
  sdk.tasks = [{ label: "Search official architecture references", kind: "web-search" }, { label: "Draw the sourced diagram", kind: "artifact" }];
  const permission = { kind: "mcp" as const, serverName: "github-mcp-server", toolName: "web_search", toolTitle: "Search the web", readOnly: true };
  const check = async (toolName: string) => sdk.configuration!.onPermissionRequest!({ ...permission, toolName }, { sessionId: sdk.session.sessionId });
  sdk.onTask = async () => {
    assert.deepEqual(await check("web_search"), { kind: "approve-once" });
    assert.equal((await check("create_issue")).kind, "reject");
    assert.equal((await sdk.configuration!.onPermissionRequest!({ ...permission, serverName: "another-server" }, { sessionId: sdk.session.sessionId })).kind, "reject");
    sdk.search();
  };
  sdk.onSend = async () => {
    assert.equal((await check("web_search")).kind, "approve-once");
    await sdk.submit(artifact);
    return undefined;
  };
  await new CopilotPrototypeGenerationProvider(options(sdk)).generate(input);
  await assertCleaned(sdk);
});

test("Copilot validates a file submission and retains source deliverables after workspace cleanup", async () => {
  const sdk = mockSdk();
  sdk.onSend = async () => {
    const directory = sdk.configuration!.workingDirectory!;
    await writeFile(join(directory, "artifact.json"), JSON.stringify(artifact));
    await writeFile(join(directory, "deliverables", "README.md"), "# Architecture\nBrowser → API → database\n");
    const validation = await sdk.invoke("validate_canvas_artifact", { path: "artifact.json" }) as { resultType: string };
    assert.equal(validation.resultType, "success");
    const submission = await sdk.invoke("submit_canvas_artifact_file", { path: "artifact.json" }) as { resultType: string };
    assert.equal(submission.resultType, "success");
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate(input);
  assert.deepEqual(result.document.sourceFiles, [{ path: "README.md", content: "# Architecture\nBrowser → API → database\n" }]);
  await assertCleaned(sdk);
});

test("invalid retained files reject submission before progress claims the artifact completed", async () => {
  const sdk = mockSdk();
  const snapshots: PrototypeGenerationProgress[] = [];
  sdk.onSend = async () => {
    const path = join(sdk.configuration!.workingDirectory!, "deliverables", "broken.bin");
    await writeFile(path, Buffer.from([255]));
    assert.equal((await sdk.submit(artifact) as { resultType: string }).resultType, "failure");
    assert.equal(snapshots.at(-1)?.steps.at(-1)?.status, "active");
    await rm(path);
    assert.equal((await sdk.submit(artifact) as { resultType: string }).resultType, "success");
    return undefined;
  };
  await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, onProgress: (progress) => snapshots.push(progress) });
  assert.equal(snapshots.at(-1)?.steps.at(-1)?.status, "complete");
  await assertCleaned(sdk);
});

test("Copilot asks the client a question and uses its answer in the final artifact", async () => {
  const sdk = mockSdk();
  let label = "";
  sdk.onTask = async () => {
    const reply = await sdk.configuration!.onUserInputRequest!({ question: "Which database?", choices: ["PostgreSQL", "SQLite"], allowFreeform: true }, { sessionId: sdk.session.sessionId });
    label = reply.answer;
  };
  sdk.onSend = async () => {
    const graph = structuredClone(artifact);
    graph.nodes[2]!.label = label;
    await sdk.submit(graph);
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, onInteraction: async (request) => {
    assert.equal(request.kind, "question");
    return { kind: "answer", answer: "SQLite", wasFreeform: false };
  } });
  assert.equal(result.document.kind, "diagram");
  if (result.document.kind === "diagram") assert.equal(result.document.nodes[result.document.nodeOrder[2]!]!.label, "SQLite");
  await assertCleaned(sdk);
});

test("overlapping Copilot questions do not leave a stale user-input stage after both answers", async () => {
  const sdk = mockSdk();
  const answers: Array<() => void> = [];
  sdk.onTask = async () => {
    const ask = sdk.configuration!.onUserInputRequest!;
    const first = ask({ question: "First private question?", allowFreeform: true }, { sessionId: sdk.session.sessionId });
    const second = ask({ question: "Second private question?", allowFreeform: true }, { sessionId: sdk.session.sessionId });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(answers.length, 2);
    answers[0]!();
    await first;
    answers[1]!();
    await second;
    throw new Error("private SDK failure after both answers");
  };
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate({
    ...input,
    onInteraction: async () => new Promise((resolve) => { answers.push(() => resolve({ kind: "answer", answer: "Private answer", wasFreeform: true })); }),
  }), (error: unknown) => {
    const details = generationFailureDetails(error);
    assert.equal(details.code, "generation_session_failed");
    assert.equal(details.diagnostic?.stage, "task");
    assert.equal(details.diagnostic?.stepIndex, 1);
    assert.equal(details.diagnostic?.taskKind, "analyze");
    assert.doesNotMatch(JSON.stringify(details), /private/iu);
    return true;
  });
  await assertCleaned(sdk);
});

test("Copilot waits beyond five minutes for user input and remains cancellable", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const sdk = mockSdk();
  const controller = new AbortController();
  let questionStarted!: () => void;
  const waitingForQuestion = new Promise<void>((resolve) => { questionStarted = resolve; });
  sdk.onTask = async () => {
    await sdk.configuration!.onUserInputRequest!({ question: "Private pending question?", allowFreeform: true }, { sessionId: sdk.session.sessionId });
  };
  let settled = false;
  const generation = new CopilotPrototypeGenerationProvider(options(sdk)).generate({
    ...input,
    signal: controller.signal,
    onInteraction: async () => { questionStarted(); return new Promise(() => {}); },
  });
  void generation.then(() => { settled = true; }, () => { settled = true; });
  const rejected = assert.rejects(generation, (error: unknown) => {
    const details = generationFailureDetails(error);
    assert.equal(details.code, "generation_cancelled");
    assert.equal(details.diagnostic?.stage, "user_input");
    assert.equal(details.diagnostic?.stepIndex, 1);
    assert.equal(details.diagnostic?.taskKind, "analyze");
    assert.equal(details.diagnostic?.timeoutMs, undefined);
    assert.equal(details.diagnostic?.elapsedMs, 360_000);
    assert.doesNotMatch(JSON.stringify(details), /private/iu);
    return true;
  });
  await waitingForQuestion;
  context.mock.timers.tick(360_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  controller.abort();
  await rejected;
  await assertCleaned(sdk);
});

test("Copilot edits the seeded canonical file without rekeying IDs or changing unselected content", async () => {
  const sdk = mockSdk();
  const original = buildDocument(artifact, input);
  if (original.kind !== "diagram") throw new Error("Expected diagram");
  original.sourceFiles = [{ path: "z.txt", content: "z" }, { path: "a.txt", content: "a" }];
  const selectedId = original.nodeOrder[1]!;
  sdk.onSend = async () => {
    const directory = sdk.configuration!.workingDirectory!;
    const candidate = JSON.parse(await readFile(join(directory, "artifact.json"), "utf8")) as typeof original;
    assert.deepEqual(candidate, original);
    candidate.nodes[selectedId]!.label = "Verified API";
    await writeFile(join(directory, "artifact.json"), JSON.stringify(candidate));
    const submitted = await sdk.invoke("submit_canvas_artifact_file", { path: "/workspace/artifact.json" }) as { resultType: string };
    assert.equal(submitted.resultType, "success");
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, now: "2026-09-13T00:01:00.000Z", artifactEdit: { document: original, scope: "selection", semanticObjectIds: [selectedId] } });
  assert.deepEqual(result.document, { ...original, updatedAt: "2026-09-13T00:01:00.000Z", nodes: { ...original.nodes, [selectedId]: { ...original.nodes[selectedId], label: "Verified API" } } });
  await assertCleaned(sdk);
});

test("a full-artifact file edit can update a retained source without changing the graph", async () => {
  const sdk = mockSdk();
  const original = buildDocument(artifact, input);
  original.sourceFiles = [{ path: "README.md", content: "Before" }];
  sdk.onSend = async () => {
    await writeFile(join(sdk.configuration!.workingDirectory!, "deliverables", "README.md"), "After");
    const result = await sdk.invoke("submit_canvas_artifact_file", { path: "artifact.json" }) as { resultType: string };
    assert.equal(result.resultType, "success");
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, artifactEdit: { document: original, scope: "prototype", semanticObjectIds: [] } });
  assert.deepEqual(result.document, { ...original, sourceFiles: [{ path: "README.md", content: "After" }] });
  await assertCleaned(sdk);
});

test("Copilot does not invent a failed TODO when session creation fails before planning", async () => {
  const sdk = mockSdk();
  sdk.client.createSession = async () => { throw new Error("private upstream startup output"); };
  const snapshots: PrototypeGenerationProgress[] = [];
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, onProgress: (progress) => snapshots.push(progress) }), { code: "generation_session_failed" });
  assert.ok(snapshots.length > 0);
  assert.ok(snapshots.every((progress) => progress.steps.length === 0));
  await assertCleaned(sdk, false);
});

test("Copilot rejects premature artifacts, changed plans, and out-of-order task completion", async () => {
  const sdk = mockSdk();
  sdk.automatePlan = false;
  sdk.onSend = async () => {
    if (sdk.prompts.length === 1) {
      assert.match(JSON.stringify(await sdk.submit(artifact)), /Complete the planned TODOs/);
      await sdk.invoke("plan_canvas_tasks", { tasks: sdk.tasks });
    } else if (sdk.prompts.length === 2) {
      assert.match(JSON.stringify(await sdk.invoke("plan_canvas_tasks", { tasks: sdk.tasks })), /already fixed/);
      assert.match(JSON.stringify(await sdk.invoke("complete_canvas_task", { taskId: "task-2", summary: "Skip analysis" })), /only the current/);
      assert.match(JSON.stringify(await sdk.submit(artifact)), /Complete the planned TODOs/);
      await sdk.invoke("complete_canvas_task", { taskId: "task-1", summary: "Browser calls API; API queries database." });
    } else await sdk.submit(artifact);
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate(input);
  assert.equal(result.document.name, artifact.name);
  await assertCleaned(sdk);
});

test("Copilot falls back to the user request when two planning attempts are malformed", async () => {
  const sdk = mockSdk();
  sdk.tasks = [{ label: "Create output too early", kind: "artifact" }, { label: "Analyze later", kind: "analyze" }];
  const snapshots: PrototypeGenerationProgress[] = [];
  sdk.onSend = async prompt => { assert.match(prompt, /original request/); await sdk.submit(artifact); return undefined; };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, onProgress: (progress) => snapshots.push(progress) });
  assert.equal(sdk.prompts.length, 3);
  assert.equal(result.document.kind, "diagram");
  assert.deepEqual(result.progress?.steps.map(step => step.status), ["complete"]);
  assert.equal(result.progress?.warnings?.[0]?.code, "generation_plan_invalid");
  await assertCleaned(sdk);
});

test("Copilot source display ignores unsafe links from web results", async () => {
  const sdk = mockSdk();
  sdk.tasks = [{ label: "Search official architecture references", kind: "web-search" }, { label: "Produce the verified diagram", kind: "artifact" }];
  sdk.onTask = async () => { sdk.search(true, JSON.stringify({ text: { annotations: ["https://user:secret@example.com/private", "https://127.0.0.1/private", "javascript:alert(1)", "https://docs.github.com/en/copilot"].map((url) => ({ url_citation: { url } })) } })); };
  sdk.onSend = async () => { await sdk.submit(artifact); return undefined; };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate(input);
  assert.deepEqual(result.progress?.sources, [{ title: "docs.github.com", url: "https://docs.github.com/en/copilot" }]);
  await assertCleaned(sdk);
});

test("Copilot attributes structured web results only to native URL citations", async () => {
  const sdk = mockSdk();
  sdk.tasks = [{ label: "Search the SDK documentation", kind: "web-search" }, { label: "Draw the documented architecture", kind: "artifact" }];
  sdk.onTask = async () => {
    sdk.search(true, JSON.stringify({
      type: "output_text",
      text: {
        value: JSON.stringify({ url_citation: { title: "Synthesized citation", url: "https://example.com/synthesized" }, markdown: "[Invented path](https://docs.github.com/incorrect-path)\u30103:5\u2020source\u3011" }),
        annotations: [{ url_citation: { title: "Set up the Copilot SDK", url: "https://docs.github.com/en/copilot/how-tos/copilot-sdk/setup" } }],
      },
      bing_searches: [{ url: "https://www.bing.com/search?q=private-query" }],
    }));
  };
  sdk.onSend = async () => { await sdk.submit(artifact); return undefined; };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate(input);
  assert.deepEqual(result.progress?.sources, [{ title: "Set up the Copilot SDK", url: "https://docs.github.com/en/copilot/how-tos/copilot-sdk/setup" }]);
  await assertCleaned(sdk);
});

test("Copilot repairs an invalid reference exactly once using the same graph validator", async () => {
  const sdk = mockSdk();
  const invalid = structuredClone(artifact);
  invalid.edges[0]!.sourceNodeKey = "missing";
  sdk.onSend = async () => { await sdk.submit(sdk.prompts.length === 3 ? invalid : artifact); return undefined; };
  await new CopilotPrototypeGenerationProvider(options(sdk)).generate(input);

  assert.equal(sdk.prompts.length, 4);
  assert.match(sdk.prompts[3]!, /Repair the complete artifact/);
  assert.match(sdk.prompts[3]!, /references unknown key missing/);
  assert.match(sdk.prompts[3]!, /Previous artifact:/);
  await assertCleaned(sdk);
});

test("Copilot validates native HTML entrypoint before accepting a submission", async () => {
  const sdk = mockSdk();
  const ui = htmlAppResponse();
  const invalid = structuredClone(ui);
  invalid.entrypoint = "missing.html";
  sdk.onSend = async () => { await sdk.submit(sdk.prompts.length === 3 ? invalid : ui); return undefined; };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, kind: "web" });
  assert.equal(result.document.kind, "html");
  assert.match(sdk.prompts[3]!, /entrypoint|missing.html/);
  assert.ok((sdk.configuration?.tools?.[0]?.parameters as Record<string, unknown>)["properties"]);
  await assertCleaned(sdk);
});

test("Copilot publishes validated HTML pages in order before final submission without repeating preview payloads", async () => {
  const sdk = mockSdk();
  const snapshots: PrototypeGenerationProgress[] = [];
  const pages = [{ id: "home", title: "Home", entrypoint: "index.html" }, { id: "settings", title: "Settings", entrypoint: "settings.html" }];
  const fixture = htmlAppResponse();
  fixture.files.push({ path: "settings.html", content: "<!doctype html><html><head><title>Settings</title></head><body><h1>Settings are being created</h1></body></html>" });
  const resultType = (result: unknown) => (result as { resultType: string }).resultType;
  sdk.onTask = async () => {
    assert.equal(resultType(await sdk.invoke("plan_canvas_pages", { pages })), "success");
    assert.deepEqual(snapshots.at(-1)?.pages?.map((page) => page.status), ["active", "pending"]);
    assert.equal(resultType(await sdk.invoke("plan_canvas_pages", { pages })), "failure");
    const configuration = sdk.configuration!;
    for (const toolName of ["plan_canvas_pages", "publish_canvas_page"]) {
      const denied = await configuration.hooks!.onPreToolUse!({ toolName, toolArgs: {}, sessionId: "delegated-session", timestamp: new Date(), workingDirectory: configuration.workingDirectory! }, { sessionId: sdk.session.sessionId });
      assert.equal(denied?.permissionDecision, "deny");
    }
  };
  sdk.onSend = async () => {
    const workspace = sdk.configuration!.workingDirectory!;
    await writeFile(join(workspace, "artifact.json"), JSON.stringify({ ...fixture, files: [] }));
    for (const file of fixture.files.filter((file) => file.path !== "styles.css")) await writeFile(join(workspace, "app", file.path), file.content);
    const publish = (pageId: string) => sdk.invoke("publish_canvas_page", { pageId, path: "artifact.json" });
    assert.equal(resultType(await publish("settings")), "failure");
    const invalid = await publish("home") as { resultType: string; textResultForLlm: string };
    assert.equal(invalid.resultType, "failure");
    assert.match(invalid.textResultForLlm, /styles.css/);
    assert.equal(snapshots.filter((snapshot) => snapshot.pagePreview !== undefined).length, 0);
    assert.deepEqual(snapshots.at(-1)?.pages?.map((page) => page.status), ["active", "pending"]);
    await writeFile(join(workspace, "app", "styles.css"), fixture.files.find((file) => file.path === "styles.css")!.content);
    assert.equal(resultType(await publish("home")), "success");
    const homeSnapshot = snapshots.at(-1)!;
    assert.equal(homeSnapshot.pagePreview?.pageId, "home");
    assert.equal(homeSnapshot.pagePreview?.document.entrypoint, "index.html");
    assert.deepEqual(homeSnapshot.pages?.map((page) => page.status), ["complete", "active"]);
    assert.match(homeSnapshot.pagePreview!.document.files.find((file) => file.path === "settings.html")!.content, /being created/);
    sdk.search();
    assert.equal(snapshots.at(-1)?.pagePreview, undefined, "Ordinary tool progress must not repeat the App source payload");
    assert.deepEqual(snapshots.at(-1)?.pages, homeSnapshot.pages);
    assert.equal(resultType(await publish("home")), "success", "An already published page may be refreshed");
    const settings = fixture.files.find((file) => file.path === "settings.html")!;
    settings.content = '<!doctype html><html><head><title>Settings</title></head><body><h1>Your settings</h1><label>Name <input value="Jamie"></label></body></html>';
    await writeFile(join(workspace, "app", settings.path), settings.content);
    assert.equal(resultType(await publish("settings")), "success");
    assert.equal(snapshots.at(-1)?.pagePreview?.document.entrypoint, "settings.html");
    assert.deepEqual(snapshots.at(-1)?.pages?.map((page) => page.status), ["complete", "complete"]);
    assert.equal(JSON.parse(await readFile(join(workspace, "artifact.json"), "utf8")).entrypoint, "index.html", "Previewing another entrypoint must not rewrite the canonical App");
    assert.equal(resultType(await sdk.invoke("submit_canvas_artifact_file", { path: "artifact.json" })), "success");
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, kind: "web", onProgress: (progress) => snapshots.push(progress) });
  assert.equal(result.document.kind, "html");
  assert.equal(result.document.kind === "html" ? result.document.entrypoint : undefined, "index.html");
  assert.equal(snapshots.filter((snapshot) => snapshot.pagePreview !== undefined).length, 3);
  assert.equal(result.progress?.pagePreview, undefined);
  assert.deepEqual(result.progress?.pages?.map((page) => page.status), ["complete", "complete"]);
  assert.match(JSON.stringify(sdk.configuration?.systemMessage), /immediately call publish_canvas_page/);
  await assertCleaned(sdk);
});

test("Copilot resumes saved pages and completed task results in a fresh workspace without rebuilding them", async () => {
  const first = mockSdk();
  const fixture = htmlAppResponse();
  const homeSource = fixture.files[0]!.content;
  fixture.files.push({ path: "settings.html", content: "<!doctype html><html><head><title>Settings</title></head><body><h1>Settings are being created</h1></body></html>" });
  const pages = [{ id: "home", title: "Home", entrypoint: "index.html" }, { id: "settings", title: "Settings", entrypoint: "settings.html" }];
  let saved: PrototypeGenerationCheckpoint | undefined;
  let published = false;
  first.onTask = async () => { await first.invoke("plan_canvas_pages", { pages }); first.search(); };
  first.onSend = async () => {
    const workspace = first.configuration!.workingDirectory!;
    await writeFile(join(workspace, "artifact.json"), JSON.stringify({ ...fixture, files: [] }));
    for (const file of fixture.files) await writeFile(join(workspace, "app", file.path), file.content);
    await writeFile(join(workspace, "deliverables", "decisions.md"), "Retain the chosen design and completed home page.\n");
    assert.equal((await first.invoke("publish_canvas_page", { pageId: "home", path: "artifact.json" }) as { resultType: string }).resultType, "success");
    throw new Error("Server interrupted before the next page");
  };
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(first)).generate({ ...input, kind: "web",
    onCheckpoint: async checkpoint => { saved = structuredClone(checkpoint); },
    onProgress: progress => {
      if (progress.pagePreview === undefined) return;
      assert.equal(saved?.progress.pagePreview?.pageId, progress.pagePreview.pageId, "Ready pages must be durable before becoming visible");
      published = true;
    },
  }));
  assert.ok(published && saved);
  assert.deepEqual(saved.progress.pages?.map(page => page.status), ["complete", "active"]);
  assert.equal(saved.tasks[0]?.status, "complete");
  assert.match(saved.tasks[0]!.summary!, /components and their relationships/);
  await assertCleaned(first);

  const second = mockSdk();
  second.automateDesign = false;
  second.onTask = async () => { assert.fail("Completed analysis must not run again"); };
  second.onSend = async prompt => {
    assert.match(prompt, /Resume the interrupted generation/);
    assert.match(prompt, /Established the components and their relationships/);
    const workspace = second.configuration!.workingDirectory!;
    assert.equal(await readFile(join(workspace, "app", "index.html"), "utf8"), homeSource);
    assert.equal(await readFile(join(workspace, "deliverables", "decisions.md"), "utf8"), "Retain the chosen design and completed home page.\n");
    await writeFile(join(workspace, "app", "settings.html"), "<!doctype html><html><head><title>Settings</title></head><body><h1>Your completed settings</h1></body></html>");
    assert.equal((await second.invoke("publish_canvas_page", { pageId: "settings", path: "artifact.json" }) as { resultType: string }).resultType, "success");
    assert.equal((await second.invoke("submit_canvas_artifact_file", { path: "artifact.json" }) as { resultType: string }).resultType, "success");
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(second)).generate({ ...input, kind: "web", resumeCheckpoint: saved, onCheckpoint: async checkpoint => { saved = checkpoint; } });
  assert.equal(second.prompts.length, 1);
  assert.equal(result.document.kind, "html");
  if (result.document.kind !== "html") throw new Error("HTML required");
  assert.equal(result.document.entrypoint, "index.html");
  assert.equal(result.document.files.find(file => file.path === "index.html")?.content, homeSource);
  assert.deepEqual(result.document.sourceFiles, [{ path: "decisions.md", content: "Retain the chosen design and completed home page.\n" }]);
  assert.deepEqual(result.progress?.pages?.map(page => page.status), ["complete", "complete"]);
  assert.deepEqual(saved?.completedDocument, result.document);
  await assertCleaned(second);
  const replay = new CopilotPrototypeGenerationProvider({ ...options(mockSdk()), createClient: () => { throw new Error("A completed checkpoint must not call the model again"); } });
  assert.deepEqual((await replay.generate({ ...input, kind: "web", resumeCheckpoint: saved! })).document, result.document);
});

test("Copilot does not publish a ready page when its checkpoint cannot be saved", async () => {
  const sdk = mockSdk();
  const snapshots: PrototypeGenerationProgress[] = [];
  sdk.onTask = async () => { await sdk.invoke("plan_canvas_pages", { pages: [{ id: "home", title: "Home", entrypoint: "index.html" }] }); };
  sdk.onSend = async () => {
    await writeFile(join(sdk.configuration!.workingDirectory!, "artifact.json"), JSON.stringify(htmlAppResponse()));
    const result = await sdk.invoke("publish_canvas_page", { pageId: "home", path: "artifact.json" }) as { resultType: string };
    assert.equal(result.resultType, "failure");
    return undefined;
  };
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, kind: "web", onProgress: progress => snapshots.push(progress), onCheckpoint: async checkpoint => {
    if (checkpoint.document !== undefined) {
      sdk.configuration?.onEvent?.({ id: "during-save", timestamp: input.now, parentId: null, type: "assistant.message_delta", ephemeral: true, data: { messageId: "response", deltaContent: "The page is ready" } });
      throw new Error("Database unavailable");
    }
  } }), error => generationFailureDetails(error).code === "generation_provider_failed");
  assert.equal(snapshots.filter(progress => progress.pagePreview !== undefined).length, 0);
  assert.equal(snapshots.some(progress => progress.pages?.some(page => page.status === "complete")), false);
  await assertCleaned(sdk);
});

test("Copilot repeats completed visual review after restoring a new session", async () => {
  const first = mockSdk();
  first.tasks = [{ label: "Prepare the booking page", kind: "analyze" }, { label: "Review the rendered booking page", kind: "review" }, { label: "Deliver the reviewed App", kind: "artifact" }];
  let savedReview: PrototypeGenerationCheckpoint | undefined;
  first.onTask = async () => {
    await writeFile(join(first.configuration!.workingDirectory!, "artifact.json"), JSON.stringify(htmlAppResponse()));
    await first.invoke("plan_canvas_pages", { pages: [{ id: "home", title: "Home", entrypoint: "index.html" }] });
    await first.invoke("publish_canvas_page", { pageId: "home", path: "artifact.json" });
  };
  const execute = (sdk: ReturnType<typeof mockSdk>) => async (prompt: string) => {
    if (prompt.includes("Task kind: review")) {
      assert.equal((await sdk.invoke("complete_canvas_task", { taskId: "task-2", summary: "Use the old screenshots." }) as { resultType: string }).resultType, "failure");
      for (const width of [1280, 390]) {
        assert.equal((await sdk.invoke("inspect_canvas_app", { path: "artifact.json", entrypoint: "index.html", width, probes: [{ type: "click", selector: "#book", expect: { selector: "#status", state: "text", value: "Booking confirmed locally" } }] }) as { resultType: string }).resultType, "success");
      }
      assert.equal((await sdk.invoke("complete_canvas_task", { taskId: "task-2", summary: "Inspected the saved source in both current viewports." }) as { resultType: string }).resultType, "success");
    } else assert.equal((await sdk.invoke("submit_canvas_artifact_file", { path: "artifact.json" }) as { resultType: string }).resultType, "success");
    return undefined;
  };
  first.onSend = execute(first);
  await new CopilotPrototypeGenerationProvider({ ...options(first), htmlAppInspector: htmlInspectorFixture() }).generate({ ...input, kind: "web", onCheckpoint: async checkpoint => {
    if (checkpoint.tasks[1]?.status === "complete" && checkpoint.completedDocument === undefined) savedReview = checkpoint;
  } });
  assert.ok(savedReview);
  await assertCleaned(first);
  const second = mockSdk();
  second.automateDesign = false;
  second.onTask = async () => assert.fail("Completed source preparation must be preserved");
  second.onSend = execute(second);
  const widths: number[] = [];
  await new CopilotPrototypeGenerationProvider({ ...options(second), htmlAppInspector: htmlInspectorFixture(request => widths.push(request.viewport.width)) }).generate({ ...input, kind: "web", resumeCheckpoint: savedReview });
  assert.equal(second.prompts.length, 2);
  assert.match(second.prompts[0]!, /Task kind: review/);
  assert.deepEqual(widths, [1280, 390]);
  await assertCleaned(second);
});

test("Copilot rejects duplicate SPA entrypoints and malformed page plans without fixing an invalid plan", async () => {
  const sdk = mockSdk();
  const page = { id: "home", title: "Home", entrypoint: "index.html" };
  sdk.onTask = async () => {
    for (const pages of [[], Array.from({ length: 13 }, (_, index) => ({ ...page, id: `page-${index}`, entrypoint: `page-${index}.html` })), [page, { ...page, title: "Settings", entrypoint: "settings.html" }], [page, { ...page, id: "settings", title: "Settings" }], [page, { ...page, id: "settings", entrypoint: "settings.html" }], [{ ...page, entrypoint: "index.html#settings" }], [{ ...page, entrypoint: "./index.html" }], [{ ...page, entrypoint: "../index.html" }], [{ ...page, entrypoint: "/index.html" }]]) {
      assert.equal((await sdk.invoke("plan_canvas_pages", { pages }) as { resultType: string }).resultType, "failure");
    }
    assert.equal((await sdk.invoke("plan_canvas_pages", { pages: [page] }) as { resultType: string }).resultType, "success");
  };
  sdk.onSend = async () => {
    const workspace = sdk.configuration!.workingDirectory!;
    await writeFile(join(workspace, "artifact.json"), JSON.stringify(htmlAppResponse()));
    assert.equal((await sdk.invoke("publish_canvas_page", { pageId: "home", path: "artifact.json" }) as { resultType: string }).resultType, "success");
    await sdk.submit(htmlAppResponse());
    return undefined;
  };
  await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, kind: "web" });
  await assertCleaned(sdk);
});

test("Copilot delivers source-valid terminal JSON without requiring separate page publication", async () => {
  const sdk = mockSdk();
  sdk.onTask = async () => { await sdk.invoke("plan_canvas_pages", { pages: [{ id: "home", title: "Home", entrypoint: "index.html" }] }); };
  sdk.onSend = async () => assistant(JSON.stringify(htmlAppResponse()));
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, kind: "web" });
  assert.equal(result.document.kind, "html");
  assert.deepEqual(result.progress?.pages?.map(page => page.status), ["complete"]);
  await assertCleaned(sdk);
});

test("Copilot delivers streamed Apps without a page plan and rejects tools before an active TODO", async () => {
  const sdk = mockSdk();
  sdk.automatePlan = false;
  sdk.onSend = async (prompt) => {
    if (prompt.includes("Plan the request now.")) {
      for (const name of ["plan_canvas_pages", "publish_canvas_page"]) assert.equal((await sdk.invoke(name, {}) as { resultType: string }).resultType, "failure");
      await sdk.invoke("plan_canvas_tasks", { tasks: sdk.tasks });
      return undefined;
    }
    if (prompt.includes("Task kind: analyze")) {
      await sdk.invoke("complete_canvas_task", { taskId: "task-1", summary: "The App needs one page." });
      return undefined;
    }
    assert.equal((await sdk.submit(htmlAppResponse()) as { resultType: string }).resultType, "success");
    return assistant(JSON.stringify(htmlAppResponse()));
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, kind: "web", onProgress: () => undefined });
  assert.equal(result.document.kind, "html");
  await assertCleaned(sdk);
});

test("Copilot exposes page publishing only for new Web and Mobile Apps", async () => {
  for (const kind of ["architecture", "web", "mobile"] as const) {
    for (const editing of [false, true]) {
      const sdk = mockSdk();
      const value = kind === "architecture" ? artifact : htmlAppResponse(kind);
      const generationInput = { ...input, kind };
      const original = buildDocument(value, generationInput);
      sdk.onTask = async () => {
        for (const name of ["plan_canvas_pages", "publish_canvas_page"]) assert.equal(sdk.configuration?.tools?.some((tool) => tool.name === name), !editing && kind !== "architecture");
      };
      sdk.onSend = async () => { assert.equal((await sdk.submit(editing ? { ...original, name: "Updated App" } : value) as { resultType: string }).resultType, "success"); return undefined; };
      await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...generationInput, ...(editing ? { artifactEdit: { document: original, scope: "prototype", semanticObjectIds: [] } as const } : {}) });
      await assertCleaned(sdk);
    }
  }
});

test("Copilot validates terminal JSON fallback rather than accepting arbitrary assistant text", async () => {
  const sdk = mockSdk();
  sdk.onSend = async () => assistant(`\`\`\`json\n${JSON.stringify(artifact)}\n\`\`\``);
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate(input);
  assert.equal(result.document.name, "Service architecture");
  assert.equal(sdk.prompts.length, 3);
  await assertCleaned(sdk);
});

test("Copilot rejects repeatedly invalid documents and never returns a fixture", async () => {
  const sdk = mockSdk();
  sdk.onSend = async () => { await sdk.submit({ ...artifact, diagramType: "flowchart" }); return undefined; };
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate(input), (error: unknown) => {
    const details = generationFailureDetails(error);
    assert.equal(details.code, "generation_artifact_invalid");
    assert.equal(details.diagnostic?.stage, "artifact_validation");
    assert.equal(details.diagnostic?.attempt, 2);
    return true;
  });
  assert.equal(sdk.prompts.length, 4);
  assert.ok(sdk.calls.includes("abort"));
  await assertCleaned(sdk);
});

test("Copilot rejects empty completion without an artifact", async () => {
  const sdk = mockSdk();
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate(input), /valid editable artifact/);
  assert.equal(sdk.prompts.length, 4);
  await assertCleaned(sdk);
});

test("Copilot SDK failures never expose upstream credentials and still clean up", async () => {
  const sdk = mockSdk();
  sdk.onSend = async () => { throw new Error("Authorization failed for test-private-token"); };
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate(input), (error: unknown) => {
    assert.ok(error instanceof GenerationFailure);
    const details = generationFailureDetails(error);
    assert.equal(details.code, "generation_session_failed");
    assert.equal(details.diagnostic?.stage, "task");
    assert.equal(details.diagnostic?.stepIndex, 2);
    assert.equal(details.diagnostic?.taskKind, "artifact");
    assert.equal(details.diagnostic?.attempt, 1);
    assert.equal(details.diagnostic?.timeoutMs, undefined);
    assert.equal(details.diagnostic?.model, "test-model");
    assert.doesNotMatch(JSON.stringify(details), /test-private-token|Authorization|cause|stack/);
    return true;
  });
  await assertCleaned(sdk);
});

test("Copilot skips incomplete workspace work without exposing generated labels in warnings", async () => {
  const sdk = mockSdk();
  sdk.tasks = [
    { label: "Analyze the requested application", kind: "analyze" },
    { label: "private-user-prompt Build the app", kind: "workspace" },
    { label: "Submit the editable app", kind: "artifact" },
  ];
  const snapshots: PrototypeGenerationProgress[] = [];
  sdk.onSend = async prompt => { if (prompt.includes("Task kind: artifact")) await sdk.submit(artifact); return undefined; };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, onProgress: (progress) => snapshots.push(progress) });
  assert.equal(result.progress?.warnings?.[0]?.code, "generation_task_incomplete");
  assert.doesNotMatch(JSON.stringify(result.progress?.warnings), /private-user-prompt|Show the browser/);
  assert.deepEqual(snapshots.at(-1)?.steps.map((step) => step.status), ["complete", "skipped", "complete"]);
  assert.equal(sdk.prompts.length, 5);
  await assertCleaned(sdk);
});

test("Copilot resumes past skipped research and preserves its limitations through final delivery", async () => {
  let saved: PrototypeGenerationCheckpoint | undefined;
  const first = mockSdk();
  first.tasks = [{ label: "Search Lovart architecture", kind: "web-search" }, { label: "Draw the architecture", kind: "artifact" }];
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(first)).generate({
    ...input, onCheckpoint: async checkpoint => { saved = checkpoint; },
  }), { code: "generation_artifact_invalid" });
  assert.equal(saved?.tasks[0]?.status, "skipped");
  assert.equal(saved?.progress.warnings?.[0]?.code, "generation_web_search_incomplete");
  assert.deepEqual(saved?.progress.sources, []);
  const second = mockSdk();
  second.onSend = async prompt => {
    assert.match(prompt, /Task kind: artifact/);
    assert.match(prompt, /Online information could not be verified/);
    await second.submit(artifact);
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(second)).generate({
    ...input, resumeCheckpoint: saved!, onCheckpoint: async checkpoint => { saved = checkpoint; },
  });
  assert.equal(second.prompts.length, 1);
  assert.deepEqual(result.progress?.steps.map(step => step.status), ["skipped", "complete"]);
  assert.deepEqual(saved?.completedDocument, result.document);
  assert.equal(saved?.progress.warnings?.[0]?.code, "generation_web_search_incomplete");
  await assertCleaned(first);
  await assertCleaned(second);
});

test("Copilot cannot continue after a skipped step fails to persist", async () => {
  const sdk = mockSdk();
  sdk.tasks = [{ label: "Search Lovart architecture", kind: "web-search" }, { label: "Draw the architecture", kind: "artifact" }];
  let submitted = false;
  sdk.onSend = async prompt => { if (prompt.includes("Task kind: artifact")) { submitted = true; await sdk.submit(artifact); } return undefined; };
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate({
    ...input, onCheckpoint: async checkpoint => { if (checkpoint.tasks.some(task => task.status === "skipped")) throw new Error("Storage unavailable"); },
  }), { code: "generation_provider_failed" });
  assert.equal(submitted, false);
  await assertCleaned(sdk);
});

test("Copilot delivers an artifact even when an optional progress observer throws", async () => {
  const sdk = mockSdk();
  sdk.onSend = async () => { await sdk.submit(artifact); return undefined; };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, onProgress: () => { throw new Error("UI disconnected"); } });
  assert.equal(result.document.kind, "diagram");
  await assertCleaned(sdk);
});

test("Copilot continues past each exhausted preparatory task and settles shell work before checkpointing", async () => {
  const sdk = mockSdk(); sdk.automatePlan = false;
  sdk.tasks = ["analyze", "web-search", "research", "workspace", "review"].map(kind => ({ kind, label: `Complete ${kind} preparation` }));
  sdk.tasks.push({ kind: "artifact", label: "Create the requested diagram" });
  let settlements = 0;
  sdk.onSend = async prompt => {
    if (prompt.includes("Plan the request now.")) await sdk.invoke("plan_canvas_tasks", { tasks: sdk.tasks });
    else if (prompt.includes("Task kind: artifact")) await sdk.submit(artifact);
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider({ ...options(sdk), createShellTools: async request => ({
    ...await options(sdk).createShellTools(request), settle: async () => { settlements++; },
  }) }).generate(input);
  assert.deepEqual(result.progress?.steps.map(step => step.status), ["skipped", "skipped", "skipped", "skipped", "skipped", "complete"]);
  assert.equal(settlements, 5);
  assert.equal(result.progress?.warnings?.length, 5);
  assert.deepEqual(result.progress?.sources, []);
  await assertCleaned(sdk);
});

test("Copilot preserves a validated candidate when final artifact submission never completes", async () => {
  const sdk = mockSdk();
  sdk.onTask = async () => {
    await writeFile(join(sdk.configuration!.workingDirectory!, "artifact.json"), JSON.stringify(artifact));
    assert.equal((await sdk.invoke("validate_canvas_artifact", { path: "artifact.json" }) as { resultType: string }).resultType, "success");
  };
  sdk.onSend = async () => { await sdk.submit({ invalid: true }); return undefined; };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate(input);
  assert.equal(result.document.name, artifact.name);
  assert.ok(result.progress?.warnings?.some(warning => warning.code === "generation_task_incomplete" && warning.stepId === "task-2"));
  await assertCleaned(sdk);
});

test("Copilot retains already published page files when a final candidate omits them", async () => {
  const sdk = mockSdk();
  const fixture = htmlAppResponse();
  const publishedSource = "<!doctype html><html><head><title>Settings</title></head><body><h1>Saved settings page</h1></body></html>";
  fixture.files.push({ path: "settings.html", content: publishedSource });
  sdk.onTask = async () => {
    await sdk.invoke("plan_canvas_pages", { pages: [{ id: "home", title: "Home", entrypoint: "index.html" }, { id: "settings", title: "Settings", entrypoint: "settings.html" }] });
    await writeFile(join(sdk.configuration!.workingDirectory!, "artifact.json"), JSON.stringify(fixture));
    for (const pageId of ["home", "settings"]) assert.equal((await sdk.invoke("publish_canvas_page", { pageId, path: "artifact.json" }) as { resultType: string }).resultType, "success");
  };
  sdk.onSend = async () => {
    const updated = htmlAppResponse();
    updated.files.find(file => file.path === "index.html")!.content += "\n<!-- Latest home-page edit must survive page restoration. -->";
    assert.equal((await sdk.submit(updated) as { resultType: string }).resultType, "success");
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, kind: "web" });
  assert.equal(result.document.kind, "html");
  if (result.document.kind !== "html") throw new Error("HTML required");
  assert.equal(result.document.files.find(file => file.path === "settings.html")?.content, publishedSource);
  assert.match(result.document.files.find(file => file.path === "index.html")!.content, /Latest home-page edit must survive page restoration/);
  assert.deepEqual(result.progress?.pages?.map(page => page.status), ["complete", "complete"]);
  assert.ok(result.progress?.warnings?.some(warning => warning.code === "generation_task_incomplete"));
  await assertCleaned(sdk);
});

test("Copilot keeps an unanswered clarification explicit when the client cannot ask questions", async () => {
  const sdk = mockSdk();
  sdk.onTask = async () => {
    const reply = await sdk.configuration!.onUserInputRequest!({ question: "Choose an external deployment target", allowFreeform: true }, { sessionId: sdk.session.sessionId });
    assert.match(reply.answer, /do not invent user approval/);
  };
  sdk.onSend = async prompt => { assert.match(prompt, /clarification could not be answered/); await sdk.submit(artifact); return undefined; };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate(input);
  assert.ok(result.progress?.warnings?.some(warning => warning.code === "generation_user_input_required"));
  await assertCleaned(sdk);
});

test("Copilot retains the draft when an auxiliary agent cancellation RPC fails and still stops its runtime", async () => {
  const sdk = mockSdk();
  let cancelledAgents = 0;
  sdk.session.rpc = { cancelAllBackgroundAgents: async () => { cancelledAgents++; throw new Error("Auxiliary RPC unavailable"); } };
  sdk.onTask = async () => {
    sdk.configuration!.onEvent!({ id: "child-start", timestamp: input.now, parentId: null, type: "subagent.started", data: {
      agentName: "canvas-researcher", agentDisplayName: "Researcher", agentDescription: "Optional research", toolCallId: "research-child",
    } });
  };
  sdk.onSend = async prompt => { if (prompt.includes("Task kind: artifact")) await sdk.submit(artifact); return undefined; };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate(input);
  assert.ok(cancelledAgents > 0);
  assert.equal(result.document.kind, "diagram");
  assert.ok(result.progress?.warnings?.some(warning => warning.code === "generation_delegation_incomplete"));
  assert.deepEqual(result.progress?.steps.map(step => step.status), ["skipped", "complete"]);
  await assertCleaned(sdk);
});

for (const phase of ["authentication", "startup", "session"] as const) test(`Copilot preserves safe diagnostics for an early ${phase} failure`, async () => {
  const sdk = mockSdk();
  const fail = async (): Promise<never> => { throw new Error("Bearer private-upstream-token https://secret-endpoint.example.test?key=secret"); };
  if (phase === "startup") sdk.client.start = fail;
  if (phase === "session") sdk.client.createSession = fail;
  await assert.rejects(new CopilotPrototypeGenerationProvider({ ...options(sdk), ...(phase === "authentication" ? { tokenProvider: fail } : {}) }).generate(input), (error: unknown) => {
    const details = generationFailureDetails(error);
    assert.equal(details.code, phase === "authentication" ? "generation_provider_authentication_failed" : phase === "startup" ? "generation_provider_startup_failed" : "generation_session_failed");
    assert.equal(details.diagnostic?.stage, phase);
    assert.equal(details.diagnostic?.model, "test-model");
    assert.equal(details.diagnostic?.timeoutMs, undefined);
    assert.ok((details.diagnostic?.elapsedMs ?? -1) >= 0);
    assert.doesNotMatch(JSON.stringify(details), /Bearer|private-upstream-token|secret-endpoint|stack|cause/);
    return true;
  });
  if (phase === "authentication") assert.deepEqual(sdk.calls, []);
  else await assertCleaned(sdk, false);
});

test("Copilot refuses delivery and reports cleanup when shell cleanup fails", async () => {
  const sdk = mockSdk();
  sdk.onSend = async () => { await sdk.submit(artifact); return undefined; };
  await assert.rejects(new CopilotPrototypeGenerationProvider({
    ...options(sdk),
    createShellTools: async (input) => ({
      ...await options(sdk).createShellTools(input),
      close: async () => { throw new Error("secret cleanup response"); },
    }),
  }).generate(input), (error: unknown) => {
    const details = generationFailureDetails(error);
    assert.equal(details.code, "generation_cleanup_failed");
    assert.equal(details.diagnostic?.stage, "cleanup");
    assert.doesNotMatch(JSON.stringify(details), /secret cleanup response/);
    return true;
  });
  await assertCleaned(sdk);
});

test("Copilot generation completes after its former provider and HTTP budgets", { timeout: 5_000 }, async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const sdk = mockSdk();
  let started!: () => void;
  let finish!: () => void;
  const waiting = new Promise<void>((resolve) => { started = resolve; });
  const completion = new Promise<void>((resolve) => { finish = resolve; });
  sdk.onSend = async () => { started(); await completion; await sdk.submit(artifact); return undefined; };
  sdk.session.sendAndWait = async () => { throw new Error("Generation must not call the SDK's timed helper"); };
  let settled = false;
  const generation = new CopilotPrototypeGenerationProvider({ ...options(sdk), timeoutMs: 180_000 }).generate(input);
  void generation.then(() => { settled = true; }, () => { settled = true; });
  await waiting;
  context.mock.timers.tick(360_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  assert.equal(sdk.listenerCount, 1);
  finish();
  const result = await generation;
  assert.equal(result.document.kind, "diagram");
  assert.equal(sdk.calls.includes("abort"), false);
  await assertCleaned(sdk);
});

test("Copilot caller cancellation aborts work without exposing the caller's abort reason", async () => {
  const sdk = mockSdk();
  const controller = new AbortController();
  sdk.onSend = async () => { controller.abort(new Error("test-private-token")); return new Promise(() => {}); };
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, signal: controller.signal }), /request was cancelled/);
  assert.ok(sdk.calls.includes("abort"));
  await assertCleaned(sdk);
});

test("Copilot captures session errors while send acknowledgement remains pending and removes its listener", { timeout: 5_000 }, async () => {
  const sdk = mockSdk();
  sdk.session.send = async () => {
    sdk.emit({ id: "session-error", timestamp: input.now, parentId: null, type: "session.error", data: { errorType: "test", message: "private-provider-response" } });
    return new Promise(() => {});
  };
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate(input), (error: unknown) => {
    const details = generationFailureDetails(error);
    assert.equal(details.code, "generation_session_failed");
    assert.equal(details.diagnostic?.stage, "planning");
    assert.doesNotMatch(JSON.stringify(details), /private-provider-response/);
    return true;
  });
  await assertCleaned(sdk);
});

test("Copilot detects a runtime disconnect after send acknowledgement without session events", { timeout: 5_000 }, async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.now() });
  const sdk = mockSdk();
  let acknowledged!: () => void;
  const sent = new Promise<void>((resolve) => { acknowledged = resolve; });
  sdk.session.send = async () => { acknowledged(); return "message-id"; };
  let probes = 0;
  sdk.client.ping = async () => { probes += 1; throw new Error("private SDK transport disconnected"); };
  const generation = new CopilotPrototypeGenerationProvider(options(sdk)).generate(input);
  const rejected = assert.rejects(generation, (error: unknown) => {
    const details = generationFailureDetails(error);
    assert.equal(details.code, "generation_session_failed");
    assert.equal(details.diagnostic?.stage, "planning");
    assert.equal(details.diagnostic?.timeoutMs, undefined);
    assert.doesNotMatch(JSON.stringify(details), /private SDK transport/);
    return true;
  });
  await sent;
  // The SDK clears all session handlers when its JSON-RPC transport closes.
  sdk.clearSessionListeners();
  context.mock.timers.tick(10_000);
  await rejected;
  assert.equal(probes, 1);
  assert.ok(sdk.calls.includes("abort"));
  await assertCleaned(sdk);
  context.mock.timers.tick(60_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(probes, 1, "Cleanup must stop liveness observation");
});

test("Copilot never overlaps runtime probes or turns a pending probe into a generation deadline", { timeout: 5_000 }, async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.now() });
  const sdk = mockSdk();
  const controller = new AbortController();
  let acknowledged!: () => void;
  const sent = new Promise<void>((resolve) => { acknowledged = resolve; });
  sdk.session.send = async () => { acknowledged(); return "message-id"; };
  let rejectProbe!: (error: Error) => void;
  let probes = 0;
  sdk.client.ping = async () => { probes += 1; return new Promise((_resolve, reject) => { rejectProbe = reject; }); };
  let settled = false;
  const generation = new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, signal: controller.signal });
  void generation.then(() => { settled = true; }, () => { settled = true; });
  const cancelled = assert.rejects(generation, { code: "generation_cancelled" });
  await sent;
  context.mock.timers.tick(10_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  context.mock.timers.tick(360_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(probes, 1);
  assert.equal(settled, false);
  controller.abort();
  await cancelled;
  await assertCleaned(sdk);
  rejectProbe(new Error("private late RPC rejection"));
  context.mock.timers.tick(60_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(probes, 1);
});

test("Copilot does not read a token or start a client for an already cancelled request", async () => {
  const sdk = mockSdk();
  const controller = new AbortController();
  controller.abort();
  let readToken = false;
  await assert.rejects(new CopilotPrototypeGenerationProvider({
    ...options(sdk), tokenProvider: async () => { readToken = true; return "token"; },
  }).generate({ ...input, signal: controller.signal }), /cancelled/);
  assert.equal(readToken, false);
  assert.deepEqual(sdk.calls, []);
});

test("Copilot cleans up startup failure and force stops after graceful shutdown failure", async () => {
  const sdk = mockSdk();
  sdk.client.start = async () => { throw new Error("test-private-token startup failed"); };
  sdk.client.stop = async () => { sdk.calls.push("stop"); return [new Error("stop failed")]; };
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate(input), { code: "generation_provider_startup_failed" });
  assert.ok(sdk.calls.includes("forceStop"));
  await assertCleaned(sdk, false);
});

test("Copilot disconnects a session that arrives after request cancellation", async () => {
  const sdk = mockSdk();
  const controller = new AbortController();
  let finishCreate: ((session: CopilotSdkSession) => void) | undefined;
  sdk.client.createSession = async () => new Promise((resolveSession) => { finishCreate = resolveSession; controller.abort(); });
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, signal: controller.signal }), /cancelled/);
  assert.ok(finishCreate);
  finishCreate(sdk.session);
  await new Promise<void>((resolveTurn) => setImmediate(resolveTurn));
  assert.ok(sdk.calls.includes("disconnect"));
  assert.ok(sdk.calls.includes("forceStop"));
  await assertCleaned(sdk, false);
});

test("Copilot model listing filters disabled models and releases the client", async () => {
  const sdk = mockSdk();
  sdk.client.listModels = async () => [
    { id: "allowed", name: "Allowed model", policy: { state: "enabled", terms: "" } },
    { id: "disabled", name: "Disabled model", policy: { state: "disabled", terms: "" } },
    { id: "unconfigured", name: "Unconfigured model", policy: { state: "unconfigured", terms: "" } },
    { id: "default", name: "Default model" },
  ] as Awaited<ReturnType<CopilotSdkClient["listModels"]>>;
  assert.deepEqual(await listCopilotModels(options(sdk)), [{ id: "allowed", name: "Allowed model" }, { id: "default", name: "Default model" }]);
  assert.equal(sdk.calls.includes("create"), false);
  await assertCleaned(sdk, false);
});

for (const operation of ["list", "test"] as const) test(`Copilot ${operation} connection operation retains its deadline`, async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const sdk = mockSdk();
  let started!: () => void;
  const waiting = new Promise<void>((resolve) => { started = resolve; });
  const pending = async (): Promise<never> => { started(); return new Promise(() => {}); };
  sdk.client.listModels = pending;
  sdk.onSend = pending;
  const result = operation === "list" ? listCopilotModels(options(sdk)) : testCopilotConnection(options(sdk));
  const rejected = assert.rejects(result, { code: "generation_timeout" });
  await waiting;
  context.mock.timers.tick(2_000);
  await rejected;
  await assertCleaned(sdk, operation === "test");
});

test("Copilot connection test performs no-tool inference and checks the exact response", async () => {
  const sdk = mockSdk();
  sdk.onSend = async () => assistant("CANVAS_COPILOT_OK");
  await testCopilotConnection(options(sdk));
  assert.deepEqual(sdk.configuration?.availableTools, []);
  assert.deepEqual(sdk.configuration?.tools, []);
  assert.equal(sdk.prompts.length, 1);
  await assertCleaned(sdk);

  const failed = mockSdk();
  failed.onSend = async () => assistant("The model is unavailable");
  await assert.rejects(testCopilotConnection(options(failed)), /expected response/);
  await assertCleaned(failed);
});

test("Copilot generation does not reuse a client, token, or temporary profile across calls", async () => {
  const first = mockSdk();
  const second = mockSdk();
  for (const sdk of [first, second]) sdk.onSend = async () => { await sdk.submit(artifact); return undefined; };
  let count = 0;
  const provider = new CopilotPrototypeGenerationProvider({
    model: "model", timeoutMs: 2_000,
    createShellTools: options(first).createShellTools,
    tokenProvider: async () => `token-${++count}`,
    createClient: (configuration) => (configuration.gitHubToken === "token-1" ? first : second).createClient(configuration),
  });
  await Promise.all([provider.generate(input), provider.generate({ ...input, prototypeId: "second-artifact" })]);
  assert.equal(count, 2);
  assert.notEqual(first.clientOptions?.baseDirectory, second.clientOptions?.baseDirectory);
  await assertCleaned(first);
  await assertCleaned(second);
});

test("HTML Copilot sends real image evidence and warns when submitted source changes after review", async () => {
  const sdk = mockSdk();
  sdk.tasks = [{ label: "Prepare the community booking screen", kind: "analyze" }, { label: "Inspect booking at desktop and mobile widths", kind: "review" }, { label: "Deliver the reviewed booking App", kind: "artifact" }];
  const fixture = htmlAppResponse();
  const inspectionWidths: number[] = [];
  const selectProbe = { type: "select" as const, selector: "#owner", value: "zhou" };
  sdk.onTask = async () => { await writeFile(join(sdk.configuration!.workingDirectory!, "artifact.json"), JSON.stringify(fixture)); };
  const inspect = async (verifyOutcome = true) => {
    for (const width of [1280, 390]) {
      const result = await sdk.invoke("inspect_canvas_app", { path: "artifact.json", entrypoint: "index.html", width, probes: [selectProbe, { type: "click", selector: "#book", ...(verifyOutcome ? { expect: { selector: "#status", state: "text", value: "Booking confirmed locally" } } : {}) }] }) as { resultType: string; binaryResultsForLlm: Array<{ type: string; data: string; mimeType: string }> };
      assert.equal(result.resultType, "success");
      assert.equal(result.binaryResultsForLlm[0]?.type, "image");
      assert.equal(result.binaryResultsForLlm[0]?.data, "cG5n");
      assert.equal(result.binaryResultsForLlm[0]?.mimeType, "image/png");
    }
  };
  sdk.onSend = async (prompt) => {
    if (prompt.includes("Task kind: review")) {
      await sdk.invoke("validate_canvas_artifact", { path: "artifact.json" });
      const uninspected = await sdk.invoke("complete_canvas_task", { taskId: "task-2", summary: "Source checks passed." }) as { resultType: string; textResultForLlm: string };
      assert.equal(uninspected.resultType, "failure");
      assert.equal(uninspected.textResultForLlm, "Run inspect_canvas_app on the candidate before completing the review task.");
      await inspect(false);
      const actionOnly = await sdk.invoke("complete_canvas_task", { taskId: "task-2", summary: "The booking button was clicked." }) as { resultType: string; textResultForLlm: string };
      assert.equal(actionOnly.resultType, "failure");
      assert.match(actionOnly.textResultForLlm, /expected outcome/);
      await inspect();
      assert.equal((await sdk.invoke("complete_canvas_task", { taskId: "task-2", summary: "Reviewed both rendered viewports and the booking confirmation." }) as { resultType: string }).resultType, "success");
    } else {
      fixture.files[1]!.content += "\nbutton { border-radius: 12px; }";
      await writeFile(join(sdk.configuration!.workingDirectory!, "artifact.json"), JSON.stringify(fixture));
      const stale = await sdk.invoke("submit_canvas_artifact_file", { path: "artifact.json" }) as { resultType: string; textResultForLlm: string };
      assert.equal(stale.resultType, "success");
    }
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider({ ...options(sdk), htmlAppInspector: htmlInspectorFixture(value => { inspectionWidths.push(value.viewport.width); assert.deepEqual(value.probes?.[0], selectProbe); }) }).generate({ ...input, kind: "web" });
  assert.equal(result.document.kind, "html");
  assert.deepEqual(inspectionWidths, [1280, 390, 1280, 390]);
  assert.ok(result.progress?.warnings?.some(warning => warning.code === "generation_visual_review_failed"));
  assert.match(JSON.stringify(sdk.configuration?.systemMessage), /real isolated browser/);
  await assertCleaned(sdk);
});

function htmlReviewRecoveryFixture(preset: "web" | "mobile" = "web") {
  const sdk = mockSdk();
  const fixture = htmlAppResponse(preset);
  sdk.tasks = [
    { label: "Plan the booking App", kind: "analyze" },
    { label: "Build the booking page", kind: "analyze" },
    { label: "Review desktop and mobile booking", kind: "review" },
    { label: "Deliver the reviewed App", kind: "artifact" },
  ];
  const saveSource = () => writeFile(join(sdk.configuration!.workingDirectory!, "artifact.json"), JSON.stringify(fixture));
  sdk.onTask = async (taskId) => {
    if (taskId !== "task-2") return;
    await saveSource();
    await sdk.invoke("plan_canvas_pages", { pages: [{ id: "booking", title: "Booking", entrypoint: "index.html" }] });
    await sdk.invoke("publish_canvas_page", { pageId: "booking", path: "artifact.json" });
  };
  const inspect = (width: number) => sdk.invoke("inspect_canvas_app", { path: "artifact.json", entrypoint: "index.html", width, probes: [{ type: "click", selector: "#book", expect: { selector: "#status", state: "text", value: "Booking confirmed locally" } }] }) as Promise<{ resultType: string; textResultForLlm: string }>;
  const completeReview = () => sdk.invoke("complete_canvas_task", { taskId: "task-3", summary: "Checked the current desktop and mobile booking flow." }) as Promise<{ resultType: string; textResultForLlm: string }>;
  return { sdk, fixture, saveSource, inspect, completeReview };
}

function rejectCopilotReview(sdk: ReturnType<typeof mockSdk>, statusCode: number) {
  sdk.emit({ id: "denied", timestamp: input.now, parentId: null, type: "session.error", data: {
    errorType: "authorization", statusCode, message: "private-provider-response",
  } });
}

test("HTML Copilot resumes a review 401 in a fresh session from the last confirmed checkpoint", async () => {
  const first = htmlReviewRecoveryFixture("mobile");
  const second = htmlReviewRecoveryFixture("mobile");
  const snapshots: PrototypeGenerationProgress[] = [];
  const checkpoints: PrototypeGenerationCheckpoint[] = [];
  let tokenReads = 0;
  first.sdk.onSend = async prompt => {
    assert.match(prompt, /Task kind: review/);
    first.fixture.name = "Saved mobile candidate";
    await first.saveSource();
    assert.equal((await first.sdk.invoke("validate_canvas_artifact", { path: "artifact.json" }) as { resultType: string }).resultType, "success");
    assert.equal((await first.inspect(1280)).resultType, "success");
    rejectCopilotReview(first.sdk, 401);
    return undefined;
  };
  second.sdk.automateDesign = false;
  second.sdk.onTask = async () => assert.fail("Completed work must not run twice");
  second.sdk.onSend = async prompt => {
    if (prompt.includes("Task kind: review")) {
      assert.match(prompt, /Resume the interrupted generation/);
      assert.equal((await second.inspect(390)).resultType, "success");
      assert.equal((await second.completeReview()).resultType, "failure", "The first session's screenshot is not current evidence");
      assert.equal((await second.inspect(1280)).resultType, "success");
      assert.equal((await second.completeReview()).resultType, "success");
    } else {
      assert.match(prompt, /Task kind: artifact/);
      assert.equal((await second.sdk.invoke("submit_canvas_artifact_file", { path: "artifact.json" }) as { resultType: string }).resultType, "success");
    }
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider({
    ...options(first.sdk), htmlAppInspector: htmlInspectorFixture(),
    tokenProvider: async () => {
      if (++tokenReads === 2) await assertCleaned(first.sdk);
      return `test-credential-${tokenReads}`;
    },
    createClient: configuration => (tokenReads === 1 ? first.sdk : second.sdk).createClient(configuration),
  }).generate({ ...input, kind: "mobile", onProgress: progress => snapshots.push(progress), onCheckpoint: async checkpoint => { checkpoints.push(checkpoint); } });
  assert.equal(tokenReads, 2);
  assert.equal(second.sdk.clientOptions?.gitHubToken, "test-credential-2");
  assert.equal(second.sdk.prompts.length, 2);
  assert.equal(result.document.name, "Saved mobile candidate");
  assert.deepEqual(result.progress?.steps.map(step => step.status), ["complete", "complete", "complete", "complete"]);
  assert.deepEqual(result.progress?.pages?.map(page => page.status), ["complete"]);
  assert.ok(snapshots.every(progress => progress.steps.every(step => step.status !== "failed")));
  assert.deepEqual(checkpoints.filter(checkpoint => checkpoint.completedDocument).map(checkpoint => checkpoint.completedDocument), [result.document]);
  await assertCleaned(second.sdk);
});

for (const scenario of ["persistent 401", "403", "no durable checkpoint"] as const) test(`HTML Copilot stops on ${scenario} without skipping review`, async () => {
  const { sdk } = htmlReviewRecoveryFixture();
  const snapshots: PrototypeGenerationProgress[] = [];
  const status = scenario === "403" ? 403 : 401;
  const checkpoints: PrototypeGenerationCheckpoint[] = [];
  sdk.onSend = async prompt => {
    assert.match(prompt, /Task kind: review/);
    assert.ok(sdk.calls.filter(call => call === "create").length <= 2);
    await sdk.invoke("validate_canvas_artifact", { path: "artifact.json" });
    rejectCopilotReview(sdk, status);
    return undefined;
  };
  await assert.rejects(new CopilotPrototypeGenerationProvider({ ...options(sdk), htmlAppInspector: htmlInspectorFixture() }).generate({
    ...input, kind: "web", onProgress: progress => snapshots.push(progress),
    ...(scenario === "no durable checkpoint" ? {} : { onCheckpoint: async (checkpoint: PrototypeGenerationCheckpoint) => { checkpoints.push(checkpoint); } }),
  }), (error: unknown) => {
    const failure = generationFailureDetails(error);
    assert.equal(failure.code, status === 401 ? "generation_provider_authentication_failed" : "generation_session_failed");
    assert.equal(failure.diagnostic?.httpStatus, status);
    assert.equal(failure.diagnostic?.taskKind, "review");
    assert.equal(failure.diagnostic?.operation, "session_event");
    assert.doesNotMatch(JSON.stringify(failure), /private-provider-response/);
    return true;
  });
  assert.equal(sdk.calls.filter(call => call === "create").length, scenario === "persistent 401" ? 2 : 1);
  assert.deepEqual(snapshots.at(-1)?.steps.map(step => step.status), ["complete", "complete", "failed", "pending"]);
  assert.ok(checkpoints.every(checkpoint => checkpoint.completedDocument === undefined));
  await assertCleaned(sdk);
});

test("HTML Copilot stops if the account cannot be revalidated after a review send returns 401", async () => {
  const { sdk } = htmlReviewRecoveryFixture();
  let tokenReads = 0;
  let saved: PrototypeGenerationCheckpoint | undefined;
  const snapshots: PrototypeGenerationProgress[] = [];
  sdk.onSend = async () => { throw Object.assign(new Error("private-upstream"), { statusCode: 401 }); };
  const provider = new CopilotPrototypeGenerationProvider({
    ...options(sdk), htmlAppInspector: htmlInspectorFixture(),
    tokenProvider: async () => {
      if (++tokenReads > 1) throw new Error("private-account-changed");
      return "test-credential";
    },
  });
  await assert.rejects(provider.generate({ ...input, kind: "web", onProgress: progress => snapshots.push(progress), onCheckpoint: async checkpoint => { saved = checkpoint; } }), (error: unknown) => {
    const failure = generationFailureDetails(error);
    assert.equal(failure.code, "generation_provider_authentication_failed");
    assert.equal(failure.diagnostic?.operation, "token_read");
    assert.doesNotMatch(JSON.stringify(failure), /private-/);
    return true;
  });
  assert.equal(tokenReads, 2);
  assert.equal(sdk.calls.filter(call => call === "create").length, 1);
  assert.equal(saved?.document?.kind, "html");
  assert.equal(saved?.completedDocument, undefined);
  assert.deepEqual(snapshots.at(-1)?.steps.map(step => step.status), ["complete", "complete", "failed", "pending"]);
  await assertCleaned(sdk);
});

test("HTML Copilot completes generation after a failed inspection recovers within the same review turn", async () => {
  const { sdk, inspect, completeReview } = htmlReviewRecoveryFixture();
  const snapshots: PrototypeGenerationProgress[] = [];
  const inspectionWidths: number[] = [];
  sdk.onSend = async (prompt) => {
    if (prompt.includes("Task kind: review")) {
      assert.equal((await inspect(1280)).resultType, "failure");
      assert.equal((await inspect(1280)).resultType, "success");
      assert.equal((await inspect(390)).resultType, "success");
      assert.equal((await completeReview()).resultType, "success");
    } else {
      assert.match(prompt, /Task kind: artifact/);
      assert.equal((await sdk.invoke("submit_canvas_artifact_file", { path: "artifact.json" }) as { resultType: string }).resultType, "success");
    }
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider({ ...options(sdk), htmlAppInspector: htmlInspectorFixture(request => {
    inspectionWidths.push(request.viewport.width);
    if (inspectionWidths.length === 1) throw new Error("Temporary inspection failure");
  }) }).generate({ ...input, kind: "web", onProgress: progress => snapshots.push(progress) });
  assert.equal(result.document.kind, "html");
  assert.deepEqual(inspectionWidths, [1280, 1280, 390]);
  assert.deepEqual(result.progress?.steps.map(step => step.status), ["complete", "complete", "complete", "complete"]);
  assert.ok(sdk.prompts.some(prompt => prompt.includes("Task kind: artifact")), "Delivery must actually execute after review recovers");
  assert.ok(snapshots.every(progress => progress.steps.every(step => step.status !== "failed")));
  await assertCleaned(sdk);
});

for (const recovery of ["only one viewport", "stale screenshots after source changes"] as const) {
  test(`HTML Copilot preserves an unreviewed draft with ${recovery}`, async () => {
    const { sdk, fixture, saveSource, inspect, completeReview } = htmlReviewRecoveryFixture();
    const snapshots: PrototypeGenerationProgress[] = [];
    let inspections = 0;
    sdk.onSend = async (prompt) => {
      if (prompt.includes("Task kind: artifact")) {
        assert.equal((await sdk.invoke("submit_canvas_artifact_file", { path: "artifact.json" }) as { resultType: string }).resultType, "success");
        return undefined;
      }
      if (inspections === 0) {
        assert.equal((await inspect(1280)).resultType, "failure");
        assert.equal((await inspect(1280)).resultType, "success");
        if (recovery === "stale screenshots after source changes") {
          assert.equal((await inspect(390)).resultType, "success");
          fixture.files[1]!.content += "\nbutton { border-radius: 12px; }";
          await saveSource();
          assert.equal((await inspect(1280)).resultType, "success");
        }
      }
      const incomplete = await completeReview();
      assert.equal(incomplete.resultType, "failure");
      assert.match(incomplete.textResultForLlm, /390px needs a current screenshot/);
      return undefined;
    };
    const result = await new CopilotPrototypeGenerationProvider({ ...options(sdk), htmlAppInspector: htmlInspectorFixture(() => {
      if (++inspections === 1) throw new Error("Temporary inspection failure");
    }) }).generate({ ...input, kind: "web", onProgress: progress => snapshots.push(progress) });
    assert.equal(result.document.kind, "html");
    assert.ok(result.progress?.warnings?.some(warning => warning.code === "generation_visual_review_unavailable"));
    assert.deepEqual(snapshots.at(-1)?.steps.map(step => step.status), ["complete", "complete", "skipped", "complete"]);
    await assertCleaned(sdk);
  });
}

test("HTML Copilot delivers an explicitly unreviewed draft when inspection remains unavailable", async () => {
  const { sdk, inspect, completeReview } = htmlReviewRecoveryFixture();
  const snapshots: PrototypeGenerationProgress[] = [];
  let inspections = 0;
  sdk.onSend = async (prompt) => {
    if (prompt.includes("Task kind: artifact")) {
      assert.match(prompt, /has not passed rendered review/);
      await sdk.invoke("submit_canvas_artifact_file", { path: "artifact.json" });
      return undefined;
    }
    assert.equal((await inspect(1280)).resultType, "failure");
    assert.equal((await inspect(390)).resultType, "failure");
    assert.equal((await completeReview()).resultType, "failure");
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider({ ...options(sdk), htmlAppInspector: htmlInspectorFixture(() => {
    inspections += 1;
    throw new Error("Inspection is unavailable");
  }) }).generate({ ...input, kind: "web", onProgress: progress => snapshots.push(progress) });
  assert.equal(inspections, 4);
  assert.equal(result.document.kind, "html");
  assert.ok(result.progress?.warnings?.some(warning => warning.code === "generation_visual_review_unavailable"));
  assert.deepEqual(snapshots.at(-1)?.steps.map(step => step.status), ["complete", "complete", "skipped", "complete"]);
  await assertCleaned(sdk);
});

test("HTML Copilot attributes a session failure after review completion to review instead of pending delivery", async () => {
  const { sdk, inspect, completeReview } = htmlReviewRecoveryFixture();
  const snapshots: PrototypeGenerationProgress[] = [];
  sdk.onSend = async (prompt) => {
    assert.match(prompt, /Task kind: review/);
    assert.equal((await inspect(1280)).resultType, "success");
    assert.equal((await inspect(390)).resultType, "success");
    assert.equal((await completeReview()).resultType, "success");
    throw new Error("The session failed after accepting the review result");
  };
  await assert.rejects(new CopilotPrototypeGenerationProvider({ ...options(sdk), htmlAppInspector: htmlInspectorFixture() }).generate({
    ...input, kind: "web", onProgress: progress => snapshots.push(progress),
  }), (error: unknown) => {
    assert.ok(error instanceof GenerationFailure);
    assert.equal(error.diagnostic?.stepIndex, 3);
    return true;
  });
  assert.deepEqual(snapshots.at(-1)?.steps.map(step => step.status), ["complete", "complete", "failed", "pending"]);
  assert.ok(!sdk.prompts.some(prompt => prompt.includes("Task kind: artifact")));
  await assertCleaned(sdk);
});

test("Copilot initial planning sees attached design pixels instead of base64 inside the text prompt", async () => {
  const sdk = mockSdk();
  const base64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  sdk.onSend = async () => { await sdk.submit(htmlAppResponse()); return undefined; };
  await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, kind: "web", referenceImages: [{ revisionId: "design-reference", name: "iOS layout reference", role: "reference", mediaType: "image/png", base64, width: 1, height: 1 }] });
  assert.deepEqual(sdk.messages[0]?.attachments, [{ type: "blob", data: base64, mimeType: "image/png", displayName: "reference: iOS layout reference" }]);
  assert.ok(!sdk.prompts[0]?.includes(base64));
  assert.match(sdk.prompts[0]!, /DESIGN REFERENCE/);
  await assertCleaned(sdk);
});

test("Copilot restores reference and asset images on the first resumed turn only", async () => {
  const sdk = mockSdk();
  const provider = new CopilotPrototypeGenerationProvider(options(sdk));
  const base64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const referenceImages: NonNullable<PrototypeGenerationInput["referenceImages"]> = [
    { revisionId: "saved-reference", name: "Saved design reference", role: "reference", mediaType: "image/png", base64, width: 1, height: 1 },
    { revisionId: "saved-asset", name: "Saved brand photo", role: "asset", mediaType: "image/png", base64, width: 1, height: 1 },
  ];
  let checkpoint: PrototypeGenerationCheckpoint = {
    version: 1, providerId: provider.id, prototypeId: input.prototypeId,
    tasks: [
      { id: "task-1", label: "Identify the visual requirements", kind: "analyze", status: "complete", summary: "Preserve the provided design and brand imagery." },
      { id: "task-2", label: "Finish the remaining page details", kind: "analyze", status: "active" },
      { id: "task-3", label: "Deliver the completed App", kind: "artifact", status: "pending" },
    ],
    progress: { steps: [], sources: [] },
  };
  sdk.onTask = async taskId => { assert.equal(taskId, "task-2", "Skip the completed analysis in the restored session."); };
  sdk.onSend = async () => { await sdk.submit(htmlAppResponse()); return undefined; };
  const result = await provider.generate({ ...input, kind: "web", referenceImages, resumeCheckpoint: checkpoint, onCheckpoint: async saved => { checkpoint = saved; } });
  assert.equal(sdk.messages.length, 2, "Resume directly into remaining work without planning again.");
  assert.match(sdk.messages[0]!.prompt, /TODO task-2/);
  assert.deepEqual(sdk.messages[0]!.attachments, referenceImages.map(image => ({ type: "blob", data: image.base64, mimeType: image.mediaType, displayName: `${image.role}: ${image.name}` })));
  assert.equal(sdk.messages[1]!.attachments, undefined, "Images are already present in this SDK session.");
  assert.ok(sdk.prompts.every(prompt => !prompt.includes(base64)));
  await assertCleaned(sdk);
  const replay = new CopilotPrototypeGenerationProvider({ ...options(mockSdk()), createClient: () => { throw new Error("A completed checkpoint must not create a model session."); } });
  assert.deepEqual((await replay.generate({ ...input, kind: "web", referenceImages, resumeCheckpoint: checkpoint })).document, result.document);
});

test("native HTML can publish before its design brief without accepting a malformed brief", async () => {
  const sdk = mockSdk(); sdk.automateDesign = false;
  const fixture = htmlAppResponse();
  sdk.onTask = async () => {
    await sdk.invoke("plan_canvas_pages", { pages: [{ id: "booking", title: "Booking", entrypoint: "index.html" }] });
    await writeFile(join(sdk.configuration!.workingDirectory!, "artifact.json"), JSON.stringify(fixture));
    const premature = await sdk.invoke("publish_canvas_page", { pageId: "booking", path: "artifact.json" }) as { resultType: string; textResultForLlm: string };
    assert.equal(premature.resultType, "success");
    const invalid = await sdk.invoke("plan_canvas_design", { visualDirection: "premium" }) as { resultType: string };
    assert.equal(invalid.resultType, "failure");
    assert.equal((await sdk.invoke("plan_canvas_design", htmlAppDesignFixture) as { resultType: string }).resultType, "success");
    assert.deepEqual(JSON.parse(await readFile(join(sdk.configuration!.workingDirectory!, "design-brief.json"), "utf8")), htmlAppDesignFixture);
    await sdk.invoke("plan_canvas_pages", { pages: [{ id: "booking", title: "Booking", entrypoint: "index.html" }] });
    assert.equal((await sdk.invoke("publish_canvas_page", { pageId: "booking", path: "artifact.json" }) as { resultType: string }).resultType, "success");
  };
  sdk.onSend = async () => { await sdk.submit(fixture); return undefined; };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, kind: "web" });
  assert.equal(result.document.kind, "html");
  await assertCleaned(sdk);
});

test("Copilot defaults new Apps to prototype and honors explicitly selected page design", async () => {
  for (const purpose of [undefined, "prototype", "design"] as const) {
    const sdk = mockSdk(); sdk.automateDesign = false;
    const fixture = htmlAppResponse();
    const expectedPurpose = purpose ?? "prototype";
    const page = { id: "booking", title: "Booking", entrypoint: "index.html" };
    sdk.onTask = async () => {
      const wrong = await sdk.invoke("plan_canvas_design", { ...htmlAppDesignFixture, purpose: expectedPurpose === "prototype" ? "design" : "prototype" }) as { resultType: string; textResultForLlm: string };
      assert.equal(wrong.resultType, "failure"); assert.ok(wrong.textResultForLlm.includes(`requested App purpose is ${expectedPurpose}`));
      assert.equal((await sdk.invoke("plan_canvas_design", { ...htmlAppDesignFixture, purpose: expectedPurpose }) as { resultType: string }).resultType, "success");
      if (expectedPurpose === "design") assert.equal((await sdk.invoke("plan_canvas_pages", { pages: [page] }) as { resultType: string }).resultType, "failure", "A generic page list does not plan design content");
      const planned = expectedPurpose === "design" ? { ...page, contentBrief: { goal: "Explain this community session.", requiredContent: ["Community gardening on Sunday at 10am", "Tools are provided; bring gloves."], composition: "Lead with the session and date, then preparation and a booking area." } } : page;
      assert.equal((await sdk.invoke("plan_canvas_pages", { pages: [planned] }) as { resultType: string }).resultType, "success");
      await writeFile(join(sdk.configuration!.workingDirectory!, "artifact.json"), JSON.stringify(fixture));
      assert.equal((await sdk.invoke("publish_canvas_page", { pageId: page.id, path: "artifact.json" }) as { resultType: string }).resultType, "success");
    };
    sdk.onSend = async () => { await sdk.submit(fixture); return undefined; };
    const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, kind: "web", intent: "设计一款 iOS 记账App，工业风，有些赛博朋克的感觉", ...(purpose === undefined ? {} : { purpose }) });
    assert.equal(result.document.kind === "html" ? result.document.purpose : undefined, expectedPurpose);
    assert.equal(result.designBrief?.purpose, expectedPurpose);
    if (expectedPurpose === "design") assert.match(sdk.prompts.at(-1)!, /Tools are provided; bring gloves/);
    await assertCleaned(sdk);
  }
});

test("Copilot design edits plan page content without creating duplicate publication placeholders", async () => {
  const sdk = mockSdk(); sdk.automateDesign = false;
  const original = buildDocument(htmlAppResponse(), { ...input, kind: "web", purpose: "design" });
  assert.equal(original.kind, "html");
  const edited = structuredClone(original);
  if (edited.kind === "html") edited.files[0]!.content = edited.files[0]!.content.replace("</body>", "<p>Bring gloves; tools are provided.</p></body>");
  sdk.onTask = async () => {
    assert.ok(!sdk.configuration?.tools?.some(tool => tool.name === "publish_canvas_page"));
    assert.equal((await sdk.invoke("plan_canvas_design", { ...htmlAppDesignFixture, purpose: "design" }) as { resultType: string }).resultType, "success");
    assert.equal((await sdk.invoke("plan_canvas_pages", { pages: [{ id: "booking", title: "Booking", entrypoint: "index.html", contentBrief: {
      goal: "Explain session preparation alongside existing booking content.", requiredContent: ["Bring gloves; tools are provided."], composition: "Preserve existing layout; add preparation copy near session details.",
    } }] }) as { resultType: string }).resultType, "success");
  };
  sdk.onSend = async () => { await sdk.submit(edited); return undefined; };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, kind: "web", artifactEdit: { document: original, scope: "prototype", semanticObjectIds: [] } });
  assert.equal(result.document.kind === "html" ? result.document.purpose : undefined, "design");
  assert.equal(result.pagePlan?.[0]?.contentBrief.requiredContent[0], "Bring gloves; tools are provided.");
  assert.equal(result.progress?.pages, undefined);
  await assertCleaned(sdk);
});

test("Copilot recovers a saved HTML candidate with warnings when session.error interrupts final artifact delivery", async () => {
  const sdk = mockSdk();
  const fixture = htmlAppResponse();
  sdk.onTask = async () => {
    await writeFile(join(sdk.configuration!.workingDirectory!, "artifact.json"), JSON.stringify(fixture));
    assert.equal((await sdk.invoke("validate_canvas_artifact", { path: "artifact.json" }) as { resultType: string }).resultType, "success");
  };
  sdk.onSend = async (prompt) => {
    if (prompt.includes("Task kind: artifact")) throw new Error("Simulated final-delivery provider disconnect");
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider({
    ...options(sdk),
    htmlAppInspector: {
      async inspect() {
        throw new Error("Should not inspect after mid-session recovery");
      },
    },
  }).generate({
    ...input,
    kind: "web",
    purpose: "prototype",
  });
  assert.equal(result.document.kind, "html");
  assert.ok(result.progress?.warnings?.some(warning => warning.code === "generation_task_incomplete"));
  assert.ok(result.progress?.warnings?.some(warning => warning.code === "generation_visual_review_unavailable"));
  assert.ok(result.progress?.steps.some(step => step.status === "skipped"));
  await assertCleaned(sdk);
});

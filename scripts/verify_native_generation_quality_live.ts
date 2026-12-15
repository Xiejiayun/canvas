/** Explicit live-model acceptance. Uses Copilot or the local model service; never runs in CI. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { createNativeRenderer, nativeEngine } from "../apps/browser-runner/src/native-renderer.js";
import { createBrowserRunnerServer } from "../apps/browser-runner/src/server.js";
import { generateNativeArtifact } from "../packages/product-runtime/src/native-artifact-generation.js";
import { HttpNativeExportRenderer } from "../packages/product-runtime/src/native-export-renderer.js";
import { RenderedNativeGenerationReviewer } from "../packages/product-runtime/src/native-generation-review.js";
import { OpenAiPrototypeGenerationProvider, type PrototypeGenerationProvider } from "../packages/product-runtime/src/prototype-generation-provider.js";
import { CopilotPrototypeGenerationProvider, type CopilotSdkClient } from "../packages/product-runtime/src/copilot-prototype-generation-provider.js";
import { generationFailureDetails } from "../packages/product-runtime/src/generation-failure.js";
import { NativeArtifactEditValidationError, rejectedNativeArtifactEdit } from "../packages/product-runtime/src/native-artifact-edit-provider.js";
import type { ArtifactResourceRef } from "../packages/blob-store-contracts/src/index.js";

const root = resolve(process.cwd()), runId = `${new Date().toISOString().replace(/[:.]/gu, "-")}-${randomUUID().slice(0, 8)}`;
const output = join(root, "output/native-generation-quality-live", runId);
const model = process.env.CANVAS_NATIVE_TEST_MODEL ?? "gpt-5.6-sol";
const providerKind = process.env.CANVAS_NATIVE_PROVIDER ?? "openai";
assert.ok(providerKind === "openai" || providerKind === "copilot", "Choose openai or copilot.");
const keyFile = process.env.AERIAL_API_KEY_FILE ?? (process.env.APPDATA ? join(process.env.APPDATA, "aerial/api_key") : undefined);
if (providerKind === "openai") assert.ok(keyFile, "Configure AERIAL_API_KEY_FILE for the local model service.");
const scenarios = [
  { id: "film-night", kind: "poster" as const, intent: "设计一张1080×1440的中文社区电影夜海报。主题标题必须是‘周五放映室’，副标题‘把一个晚上留给好电影’，活动信息必须准确包含‘11月13日 周五 19:30’、‘梧桐社区文化中心’、‘免费入场 · 限额60人’。整体要有成熟的电影海报气质、清楚的信息层级和留白，使用原创矢量图形呼应放映主题，文字都必须可编辑。不要使用外部图片、占位文案或二维码。直接完成，不提问题。" },
  { id: "living-room", kind: "scene" as const, intent: "Create an editable 3D concept of a 6m by 5m living room, using meter units. Include a floor, two rear/side walls in a cutaway presentation, a three-seat sofa, a coffee table, an armchair, a rug and a low shelving unit. Arrange a usable seating area with clear circulation and believable relative scale. Use warm neutral materials, a small muted green accent and lighting that makes the geometry easy to distinguish. Save a default perspective view that frames the complete room and furnishings without hiding the seating behind walls. This is a visual concept, not a construction drawing. Use native editable geometry and no external assets. Complete without questions." },
  { id: "floor-plan-300", kind: "scene" as const, intent: "创建一张3D的户型图，300平" },
  { id: "quality-speaker", kind: "scene" as const, intent: "Create a detailed walnut desktop speaker with a rounded wooden enclosure, recessed fabric grille, metal trim and visible controls. Use the trusted quality-object compiler for real material textures and rounded geometry, then stage the product with an accurately supported floor, three-point lighting and fitted views. This is a static product visualization, not engineering CAD. Use only generated assets and complete without questions." },
].filter(scenario => !process.env.CANVAS_NATIVE_QUALITY_SCENARIO || scenario.id === process.env.CANVAS_NATIVE_QUALITY_SCENARIO);
assert.ok(scenarios.length, "Choose film-night, living-room, floor-plan-300 or quality-speaker.");
const digest = (bytes: Uint8Array | string) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

async function main() {
  await mkdir(output, { recursive: true });
  const command = promisify(execFile);
  // Match the existing live-Copilot harnesses: keep the authorized token in memory only.
  const copilotToken = providerKind === "copilot" ? process.env.CANVAS_COPILOT_TEST_TOKEN?.trim()
    || (await command("gh", ["auth", "token", "--hostname", "github.com"], { windowsHide: true })).stdout.trim() : undefined;
  if (providerKind === "copilot") assert.ok(copilotToken, "An authorized Copilot account is required.");
  const sdk = providerKind === "copilot" ? await import(pathToFileURL(createRequire(new URL("../packages/product-runtime/package.json", import.meta.url)).resolve("@github/copilot-sdk")).href) : undefined;
  const head = (await command("git", ["rev-parse", "HEAD"], { cwd: root, windowsHide: true })).stdout.trim();
  const status = (await command("git", ["status", "--porcelain"], { cwd: root, windowsHide: true })).stdout;
  const diff = (await command("git", ["diff", "HEAD", "--", "."], { cwd: root, windowsHide: true, maxBuffer: 8 * 1024 * 1024 })).stdout;
  const source = { head, dirty: Boolean(status.trim()), trackedDiffSha256: digest(diff), status,
    rendererEntrySha256: digest(await readFile(join(root, "apps/browser-runner/dist/native-renderer/entry.js"))),
    sceneEditorBundleSha256: digest(await readFile(join(root, "packages/scene-editor/dist/index.js"))),
    posterEditorBundleSha256: digest(await readFile(join(root, "packages/poster-editor/dist/index.js"))),
    reviewModuleSha256: digest(await readFile(join(root, "packages/product-runtime/src/native-artifact-review-provider.ts"))),
    harnessSha256: digest(await readFile(join(root, "scripts/verify_native_generation_quality_live.ts"))) };
  await writeFile(join(output, "source.json"), JSON.stringify(source, null, 2));
  const nativeRenderer = createNativeRenderer(nativeEngine(process.env.BROWSER_RUNNER_NATIVE_ENGINE), { maximumConcurrentRenders: 1, assetDirectory: join(root, "apps/browser-runner/dist/native-renderer") });
  const token = randomUUID() + randomUUID();
  const server = createBrowserRunnerServer({ token, nativeRenderer,
    manager: { async create() { throw new Error("unused"); }, async execute() { throw new Error("unused"); }, async close() { return false; }, async closeAll() {} },
    renderer: { async render() { throw new Error("unused"); }, async close() {} } });
  const address = await server.listen({ host: "127.0.0.1", port: 0 });
  const renderer = new HttpNativeExportRenderer({ baseUrl: address, tokenFile: "in-memory-live-acceptance-token", readToken: async () => token, timeoutMs: 60_000 });
  console.log(`Live native acceptance output: ${output}`);
  let failures = 0;
  try {
    for (const scenario of scenarios) {
      const directory = join(output, scenario.id); await mkdir(directory);
      const report: Record<string, unknown> = { scenario: scenario.id, model, inference: providerKind === "copilot" ? "real GitHub Copilot SDK" : "real OpenAI-compatible provider", renderer: "real authenticated HTTP native renderer",
        humanAcceptance: "pending", status: "running", startedAt: new Date().toISOString(), intent: scenario.intent, edits: 0, renders: 0, reviews: 0 };
      const save = async () => writeFile(join(directory, "result.json"), JSON.stringify(report, null, 2));
      await save();
      const permissions: Array<{ kind: string; toolName?: string; decision: string }> = [];
      const upstream = providerKind === "copilot"
        ? new CopilotPrototypeGenerationProvider({ tokenProvider: async () => copilotToken!, model, timeoutMs: 300_000,
          createClient(options) {
            const client: CopilotSdkClient = new sdk!.CopilotClient(options), createSession = client.createSession.bind(client);
            client.createSession = async config => {
              return createSession({ ...config, onPermissionRequest: async (request, invocation) => {
                const decision = await config.onPermissionRequest!(request, invocation);
                permissions.push({ kind: request.kind, ...(request.kind === "custom-tool" ? { toolName: request.toolName } : {}), decision: decision.kind });
                await writeFile(join(directory, "permissions.json"), JSON.stringify(permissions, null, 2));
                return decision;
              } });
            };
            return client;
          } })
        : new OpenAiPrototypeGenerationProvider({ baseUrl: process.env.CANVAS_NATIVE_MODEL_URL ?? "http://127.0.0.1:18181/v1", apiKeyFile: keyFile!, model, protocol: "openai-responses", timeoutMs: 600_000 });
      const provider: PrototypeGenerationProvider = { id: upstream.id, generate: upstream.generate.bind(upstream),
        sceneRouteKey: upstream.sceneRouteKey.bind(upstream), planScene: upstream.planScene.bind(upstream), researchScene: upstream.researchScene.bind(upstream),
        async editNative(input) {
          const index = Number(report.edits) + 1; report.edits = index; await save();
          try { return await upstream.editNative(input); }
          catch (error) {
            if (error instanceof NativeArtifactEditValidationError) {
              // These opt-in synthetic briefs contain no customer input. Keep the
              // rejected batch with its pinned source for exact local replay,
              // without serializing provider settings, callbacks or credentials.
              await writeFile(join(directory, `edit-${index}-rejected.json`), JSON.stringify({
                validationCode: error.validationCode, feedback: error.message,
                rejectedEdit: rejectedNativeArtifactEdit(error), document: input.document,
                editScope: input.editScope, now: input.now,
              }, null, 2));
            }
            throw error;
          }
        },
        async reviewNative(input) {
          const index = Number(report.reviews) + 1; report.reviews = index; await save();
          const evidence = { selection: input.selection, width: input.image.width, height: input.image.height, imageSha256: digest(Buffer.from(input.image.base64, "base64")), documentSha256: digest(JSON.stringify(input.document)) };
          await writeFile(join(directory, `review-${index}-request.json`), JSON.stringify(evidence, null, 2));
          const result = await upstream.reviewNative(input);
          await writeFile(join(directory, `review-${index}-result.json`), JSON.stringify(result, null, 2));
          return result;
        } };
      const reviewer = new RenderedNativeGenerationReviewer({ async render(input) {
        const index = Number(report.renders) + 1; report.renders = index; await save();
        await writeFile(join(directory, `render-${index}-source.json`), JSON.stringify(input.source.document, null, 2));
        const rendered = await renderer.render(input);
        await writeFile(join(directory, `render-${index}.png`), rendered.bytes);
        await writeFile(join(directory, `render-${index}-evidence.json`), JSON.stringify({ result: rendered.result, contentInspection: rendered.contentInspection }, null, 2));
        return rendered;
      } });
      console.log(`Generate ${scenario.id}`);
      try {
        // This opt-in local harness stores actual compiler bytes in its run
        // directory. Production upload authorization is covered by DB contracts.
        const resources = new Map<string, { resource: ArtifactResourceRef; path: string; uploadId: string }>();
        const result = await generateNativeArtifact(provider, { prototypeId: `live-${scenario.id}-${randomUUID()}`, kind: scenario.kind, intent: scenario.intent, now: new Date().toISOString(), modelId: model,
          async stageResource(resource, bytes) {
            assert.equal(digest(bytes), resource.hash); assert.equal(bytes.length, resource.sizeBytes);
            const path = join(directory, `${resource.hash.slice(7)}.glb`), uploadId = randomUUID();
            await writeFile(path, bytes); resources.set(resource.hash, { resource, path, uploadId });
            return { hash: resource.hash, source: { kind: "upload", uploadId } };
          },
          async readResourceBinding(binding) {
            const stored = resources.get(binding.hash); assert.ok(stored);
            assert.deepEqual(binding.source, { kind: "upload", uploadId: stored.uploadId });
            const bytes = await readFile(stored.path); assert.equal(digest(bytes), stored.resource.hash);
            return { resource: stored.resource, bytes };
          },
          reviewer, signal: AbortSignal.timeout(600_000), onCheckpoint: async checkpoint => { await writeFile(join(directory, "checkpoint.json"), JSON.stringify(checkpoint, null, 2)); } });
        assert.ok(result.progress.steps.every(step => step.status === "complete"), "Every required render and image-review step must complete.");
        assert.ok(Number(report.reviews) > 0);
        await writeFile(join(directory, "document.json"), JSON.stringify(result.document, null, 2));
        await writeFile(join(directory, "progress.json"), JSON.stringify(result.progress, null, 2));
        report.status = "model-reviewed";
      } catch (error) {
        failures++; report.status = "failed"; report.failure = generationFailureDetails(error);
        if (error instanceof NativeArtifactEditValidationError) report.validationCode = error.validationCode;
      } finally { report.completedAt = new Date().toISOString(); await save(); }
      console.log(`${scenario.id}: ${report.status}; edits=${report.edits} renders=${report.renders} reviews=${report.reviews}`);
    }
  } finally { await server.close(); await nativeRenderer.close(); }
  if (failures) process.exitCode = 1;
}
await main();

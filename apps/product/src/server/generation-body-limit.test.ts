import { deflateSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";
import { validatePrototypeArtifactDocument, type HtmlPrototypeDocument } from "@societas/prototype-artifacts";
import { parsePrototypeGenerationImages } from "@societas/product-runtime/generation-images";
import { OpenAiPrototypeGenerationProvider } from "@societas/product-runtime/prototype-generation-provider";
import { UserModelConnectionService, createUserModelConnectionHandler } from "@societas/product-runtime";
import { createProductServer, type ApiHandler, type ProductApiHandlers } from "./app";
import type { ProductAuthService } from "./google-auth";
import { GENERATION_REQUEST_BODY_LIMIT } from "../generation-request-limits";
import { htmlDesignBriefFixture, isHtmlDesignRequest } from "../../../../packages/product-runtime/test/fixtures/html-design.js";
import { htmlInspectorFixture } from "../../../../packages/product-runtime/test/fixtures/html-inspector.js";

const servers: Awaited<ReturnType<typeof createProductServer>>[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map(server => server.close())); });

/** A fully encoded PNG with deterministic noise, just below the 2 MiB image cap. */
function largePng(): Buffer {
  const width = 1024, height = 500, header = Buffer.alloc(13), scan = Buffer.alloc((width * 4 + 1) * height);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  let seed = 123456;
  for (let index = 0; index < scan.length; index++) { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; scan[index] = seed & 255; }
  for (let row = 0; row < height; row++) scan[row * (width * 4 + 1)] = 0;
  const chunk = (type: string, payload: Buffer) => {
    const data = Buffer.concat([Buffer.from(type), payload]); let crc = 0xffffffff;
    for (const byte of data) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
    const result = Buffer.alloc(payload.length + 12); result.writeUInt32BE(payload.length); data.copy(result, 4); result.writeUInt32BE((crc ^ 0xffffffff) >>> 0, result.length - 4); return result;
  };
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(scan)), chunk("IEND", Buffer.alloc(0))]);
}

function handlers(workspace: ApiHandler): ProductApiHandlers {
  const other: ApiHandler = async () => ({ statusCode: 200, body: {} });
  return { workspace, workflowGraph: other, workflowRun: other, workflowSchedule: other, boardCommand: other, candidateApply: other, undoRedo: other, presence: other, agentLifecycle: other };
}

it.each(["local", "account"] as const)("accepts valid large HTML edits with images through the %s generation route without relaxing content limits", async mode => {
  const png = largePng();
  const image = (index: number) => ({ revisionId: `screenshot-${index}`, name: `Reference ${index}`, role: "reference" as const, mediaType: "image/png" as const, base64: png.toString("base64"), width: 1024, height: 500 });
  const document: HtmlPrototypeDocument = { schemaVersion: 1, kind: "html", purpose: "design", prototypeId: "large-edit", name: "Existing App", preset: "web", defaultViewport: { width: 1280, height: 800 }, entrypoint: "index.html", createdAt: "2026-09-14", updatedAt: "2026-09-14",
    files: [{ path: "index.html", content: '<!doctype html><html lang="en"><head><title>Existing App</title></head><body><h1>A complete App</h1></body></html>' }, { path: "data.txt", content: "x".repeat(800_000) }] };
  const body = { intent: "Revise the existing App using these screenshots", prototypeId: document.prototypeId, artifactKind: "web", purpose: "design",
    artifactEdit: { document, scope: "prototype", semanticObjectIds: [] }, referenceImages: [image(0), image(1), image(2)] };
  validatePrototypeArtifactDocument(document);
  expect(parsePrototypeGenerationImages(body.referenceImages)).toHaveLength(3);
  expect(Buffer.byteLength(JSON.stringify(body))).toBeGreaterThan(8.5 * 1024 * 1024);
  const connection = { protocol: "openai-responses" as const, baseUrl: "http://127.0.0.1:9000/v1", model: "test-model", timeoutMs: 30_000 };
  const modelFetch = vi.fn<typeof fetch>(async (_url, init) => {
    const request = JSON.parse(String(init?.body));
    const content = isHtmlDesignRequest(request) ? htmlDesignBriefFixture({ purpose: "design", primaryTask: "Read the revised page while retaining its existing content.", criticalStates: ["The complete revised page"] })
      : request.text.format.name === "canvas_html_page_plan" ? { pages: [{ id: "app", title: "Existing App", entrypoint: "index.html", contentBrief: { goal: "Retain the existing complete page while applying the references.", requiredContent: ["A complete App"], composition: "Preserve the heading and existing page content." } }] }
      : request.text.format.name === "canvas_html_visual_review" ? { approved: true, feedback: "Content and presentation are complete.", probes: [] } : { ...document, name: "Revised App" };
    return Response.json({ output: [{ content: [{ type: "output_text", text: JSON.stringify(content) }] }] });
  });
  const fixtureInspector = htmlInspectorFixture();
  const htmlAppInspector = { inspect: async (input: Parameters<typeof fixtureInspector.inspect>[0]) => ({ ...await fixtureInspector.inspect(input), interactiveControls: 0 }) };
  const service = new UserModelConnectionService({ get: async () => undefined, save: async () => { throw new Error("Unused save"); }, delete: async () => undefined }, { tenantId: "test", allowLoopbackHttp: true });
  vi.spyOn(service, "providerFor").mockReturnValue(new OpenAiPrototypeGenerationProvider({ ...connection, fetchImpl: modelFetch, htmlAppInspector }));
  const actor = { actorId: "test-user", email: "test@example.com", displayName: "Test User", authMethod: "google" as const };
  const auth: ProductAuthService = { publicConfig: () => ({ googleEnabled: true, developmentAuth: false, accessRestricted: true }), authenticate: async () => actor,
    authenticateApiToken: async () => undefined, authenticateGoogleAccessToken: async () => actor, beginGoogleLogin: async () => { throw new Error("Unused login"); }, completeGoogleLogin: async () => { throw new Error("Unused login"); }, logout: async () => "", clearStateCookie: () => "" };
  const server = await createProductServer({ serveStatic: false, modelFetch, htmlAppInspector, apiHandlers: handlers(createUserModelConnectionHandler(service)), auth }); servers.push(server);
  const url = mode === "local" ? "/api/local/prototype-generation" : "/api/account/model-connection/generate";
  const request = (payload: Record<string, unknown>) => server.inject({ method: "POST", url, payload: mode === "local" ? { ...payload, connection } : payload, headers: { authorization: "Bearer test-google-access" } });
  const accepted = await request(body);
  expect(accepted.statusCode, accepted.body.slice(0, 1000)).toBe(200);
  expect(accepted.json().document.name).toBe("Revised App");
  expect(modelFetch).toHaveBeenCalledTimes(4);

  const oversizedDocument = { ...document, files: [document.files[0], { path: "data.txt", content: "x".repeat(2 * 1024 * 1024) }] };
  expect(() => validatePrototypeArtifactDocument(oversizedDocument)).toThrow("2048 KiB");
  const invalidCases = [
    { body: { ...body, artifactEdit: { ...body.artifactEdit, document: oversizedDocument } }, message: "Artifact edit document is invalid" },
    { body: { ...body, referenceImages: [{ ...image(0), base64: Buffer.concat([png, Buffer.alloc(2 * 1024 * 1024 + 1 - png.length)]).toString("base64") }] }, message: "Image bytes are invalid or too large" },
    { body: { ...body, referenceImages: [image(0), image(1), image(2), image(3)] }, message: "6 MiB" },
  ];
  for (const invalid of invalidCases) {
    const response = await request(invalid.body);
    expect(response.statusCode).not.toBe(200); expect(response.statusCode).not.toBe(413);
    expect(response.body).toContain(invalid.message);
  }
  expect(modelFetch).toHaveBeenCalledTimes(4);
  expect((await request({ ...body, referenceImages: [], padding: "x".repeat(GENERATION_REQUEST_BODY_LIMIT) })).statusCode).toBe(413);
  expect((await server.inject({ method: "POST", url: "/api/local/model-connection/test", payload: { padding: "x".repeat(1_100_000) } })).statusCode).toBe(413);
  expect(modelFetch).toHaveBeenCalledTimes(4);
}, 30_000);

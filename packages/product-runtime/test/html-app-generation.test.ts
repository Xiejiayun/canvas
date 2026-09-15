import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderHtmlPrototypeHtml, validatePrototypeArtifactDocument } from "@societas/prototype-artifacts";
import { HTML_APP_SCHEMA, buildDocument, prototypeGenerationInstructions, type PrototypeGenerationInput } from "../src/prototype-generation-provider.js";
import { prepareToolWorkspace, readWorkspaceArtifact, buildWorkspaceArtifact } from "../src/copilot-tool-workspace.js";
import { parseArtifactEditInput } from "../src/artifact-edit-input.js";
import { validateScopedArtifactEdit } from "../src/scoped-artifact-edit.js";
import { AerialPrototypeSemanticEditProvider } from "../src/prototype-semantic-edit-provider.js";
import { htmlAppResponse, htmlAppDocument } from "./fixtures/html-app.js";
import { htmlDesignBriefFixture, isHtmlDesignRequest } from "./fixtures/html-design.js";
import { materializeUiUxProMaxLicense } from "../src/ui-ux-pro-max.js";

const input: PrototypeGenerationInput = { kind: "web", prototypeId: "html-app", intent: "Create a responsive booking App", now: "2026-09-14T00:00:00.000Z" };

test("HTML generation schema requires source files and no coordinate topology", () => {
  const visit = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value)) { value.forEach(visit); return; }
    const schema = value as Record<string, unknown>;
    if (schema["type"] === "object") {
      assert.equal(schema["additionalProperties"], false);
      assert.deepEqual([...(schema["required"] as string[])].sort(), Object.keys(schema["properties"] as object).sort());
    }
    Object.values(schema).forEach(visit);
  };
  visit(HTML_APP_SCHEMA);
  assert.doesNotMatch(JSON.stringify(HTML_APP_SCHEMA), /parentKey|nodeOrder|pageOrder|navigateToPageKey/);
  assert.match(prototypeGenerationInstructions(input), /CSS Grid\/Flex/);
  assert.match(prototypeGenerationInstructions(input), /rendered evidence/);
});

test("HTML generation preserves native content and rejects incorrect presets and broken dependencies", () => {
  const source = htmlAppResponse();
  source.files[0]!.content = source.files[0]!.content.replace("Time for something new", "认识新朋友 &amp; 体验新生活");
  const document = buildDocument(source, { ...input, prototypeId: "p".repeat(320), intent: "A".repeat(20_000) });
  assert.equal(document.kind, "html");
  if (document.kind !== "html") throw new Error("Expected HTML App");
  assert.deepEqual(document.files, materializeUiUxProMaxLicense(source.files));
  validatePrototypeArtifactDocument(JSON.parse(JSON.stringify(document)));
  assert.match(renderHtmlPrototypeHtml(document), /认识新朋友/);
  assert.throws(() => buildDocument({ ...source, preset: "mobile" }, input), /preset/);
  assert.throws(() => buildDocument({ ...source, entrypoint: "missing.html" }, input), /entrypoint|missing.html/);
});

test("HTML edits preserve identity and reject unsupported page/node scopes and ineffective changes", () => {
  const document = htmlAppDocument();
  const edit = { document, scope: "prototype" as const, semanticObjectIds: [] };
  assert.deepEqual(parseArtifactEditInput(edit, document.prototypeId, "web"), edit);
  for (const scope of ["page", "selection"] as const) assert.throws(() => parseArtifactEditInput({ ...edit, scope }, document.prototypeId, "web"), /whole-App/);
  const candidate = structuredClone(document); candidate.files[1]!.content += "\nh1 { letter-spacing: -.02em; }\n";
  assert.deepEqual(validateScopedArtifactEdit(edit, candidate, input.now).kind, "html");
  assert.throws(() => validateScopedArtifactEdit(edit, { ...candidate, prototypeId: "replacement" }, input.now), /identity/);
  assert.throws(() => validateScopedArtifactEdit(edit, { ...candidate, createdAt: "2026-01-01T00:00:00.000Z" }, input.now), /creation time/);
  assert.throws(() => validateScopedArtifactEdit(edit, document, input.now), /no effective changes/);
  assert.throws(() => validateScopedArtifactEdit(edit, { ...candidate, files: candidate.files.filter((file) => file.path !== "app.js") }, input.now), /app.js/);
});

test("Copilot file submission persists app source as canonical files with separate sidecars", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "canvas-html-generation-test-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  await prepareToolWorkspace(directory, join(directory, "skills"), input);
  const source = htmlAppResponse();
  await writeFile(join(directory, "artifact.json"), JSON.stringify({ ...source, files: [] }));
  for (const file of source.files) await writeFile(join(directory, "app", file.path), file.content);
  await writeFile(join(directory, "deliverables", "README.md"), "Additional notes.\n");
  const document = await readWorkspaceArtifact(directory, "artifact.json", input);
  assert.equal(document.kind, "html");
  if (document.kind !== "html") throw new Error("Expected HTML App");
  assert.deepEqual(new Map(document.files.map((file) => [file.path, file.content])), new Map(materializeUiUxProMaxLicense(source.files).map((file) => [file.path, file.content])));
  assert.deepEqual(document.sourceFiles, [{ path: "README.md", content: "Additional notes.\n" }]);
  assert.ok(document.files.every((file) => file.path !== "README.md"));
});

test("Copilot HTML edit file mode reads changed source while direct submission uses inline files", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "canvas-html-edit-test-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const original = htmlAppDocument();
  const editInput = { ...input, artifactEdit: { document: original, scope: "prototype" as const, semanticObjectIds: [] } };
  await prepareToolWorkspace(directory, join(directory, "skills"), editInput);
  assert.equal(await readFile(join(directory, "app", "styles.css"), "utf8"), original.files[1]!.content);
  const inline = structuredClone(original); inline.files[2]!.content += "\n// Additional interaction notes\n";
  const direct = await buildWorkspaceArtifact(directory, editInput, inline);
  assert.equal(direct.kind, "html");
  if (direct.kind !== "html") throw new Error("Expected HTML App");
  assert.deepEqual(direct.files, inline.files);
  const changedCss = `${original.files[1]!.content}\nbutton { border-radius: 12px; }\n`;
  await writeFile(join(directory, "app", "styles.css"), changedCss);
  const fromFile = await readWorkspaceArtifact(directory, "artifact.json", editInput);
  if (fromFile.kind !== "html") throw new Error("Expected HTML App");
  assert.equal(fromFile.files[1]!.content, changedCss);
  assert.equal(fromFile.files[2]!.content, original.files[2]!.content);
});

test("Aerial semantic edit routes HTML through full source editing rather than a node patch", async () => {
  const original = htmlAppDocument();
  const changed = structuredClone(original); changed.files[0]!.content = changed.files[0]!.content.replace("Time for something new", "A place to belong");
  let request: Record<string, unknown> | undefined;
  const provider = new AerialPrototypeSemanticEditProvider({ baseUrl: "http://model.test/v1", apiKeyFile: "test", model: "test", timeoutMs: 1000, readApiKey: async () => "test-key", fetchImpl: async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (isHtmlDesignRequest(body)) return Response.json({ output: [{ content: [{ type: "output_text", text: JSON.stringify(htmlDesignBriefFixture()) }] }] });
    request = body;
    return Response.json({ output: [{ content: [{ type: "output_text", text: JSON.stringify(changed) }] }] });
  } });
  const result = await provider.edit({ document: original, scope: "prototype", semanticObjectIds: [], intent: "Improve the heading", now: input.now });
  assert.equal(result.document.kind, "html");
  assert.match(String(request?.["instructions"]), /native HTML/);
  assert.ok(String(request?.["input"]).includes(JSON.stringify(original.files[2]!.content)));
  assert.deepEqual(result.document.kind === "html" ? result.document.files : undefined, changed.files);
});

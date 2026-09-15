import assert from "node:assert/strict";
import { access, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createUiReferencePrototype, renderHtmlPrototypeHtml, type HtmlPrototypeDocument } from "@societas/prototype-artifacts";
import { prepareToolWorkspace, readWorkspaceArtifact } from "../src/copilot-tool-workspace.js";
import { HTML_DESIGN_MEDIA_CATALOG, HTML_DESIGN_MEDIA_GUIDANCE } from "../src/html-design-media.js";
import { HTML_DESIGN_MEDIA_ASSETS, HTML_DESIGN_MEDIA_LICENSES } from "../src/html-design-media-data.js";
import { buildDocument, OpenAiPrototypeGenerationProvider, prototypeGenerationInstructions, prototypeGenerationRequest, prototypeModelContextDocument } from "../src/prototype-generation-provider.js";
import { htmlAppDocument, htmlAppResponse } from "./fixtures/html-app.js";
import { htmlDesignBriefFixture, isHtmlDesignRequest } from "./fixtures/html-design.js";

const input = { kind: "web" as const, prototypeId: "community-media", intent: "Design a community App with member avatars and an illustrated introduction", now: "2026-09-15T00:00:00.000Z" };
const avatarPath = "canvas-assets/avatars/notionists-01.svg";
const illustrationPath = "canvas-assets/illustrations/open-peeps/sitting-relaxed.svg";
const selectedPaths = [avatarPath, illustrationPath] as const;

function mediaSource() {
  const source = htmlAppResponse();
  source.files[0]!.content = source.files[0]!.content.replace("<p>Join your community.</p>", `<p>Join your community.</p><img src="${avatarPath}" alt="Mina"><img src="${illustrationPath}" alt="">`);
  return source;
}

function assertSelectedMedia(document: HtmlPrototypeDocument) {
  for (const path of selectedPaths) assert.equal(document.files.find(file => file.path === path)?.content, HTML_DESIGN_MEDIA_ASSETS[path]!.svg);
  assert.deepEqual(document.files.filter(file => Object.hasOwn(HTML_DESIGN_MEDIA_ASSETS, file.path)).map(file => file.path).sort(), [...selectedPaths].sort());
  for (const notice of Object.values(HTML_DESIGN_MEDIA_LICENSES)) assert.equal(document.files.find(file => file.path === notice.path)?.content, notice.content);
}

function assertNoSvgBodies(value: unknown) {
  const serialized = JSON.stringify(value);
  for (const asset of Object.values(HTML_DESIGN_MEDIA_ASSETS)) assert.ok(!serialized.includes(JSON.stringify(asset.svg).slice(1, -1)), "model text context must contain paths rather than the library SVG bodies");
}

for (const protocol of ["openai-responses", "openai-chat-completions"] as const) {
  test(`${protocol} knows portable media before planning and materializes model-selected paths`, async () => {
    const brief = htmlDesignBriefFixture({ audience: "Community members", primaryTask: "Find a session and recognize the host", visualDirection: `Use readable community listings with ${avatarPath} for the host and ${illustrationPath} beside the introduction.` });
    const requests: Record<string, unknown>[] = [];
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        requests.push(body);
        const instructions = protocol === "openai-responses" ? body["instructions"] : (body["messages"] as Array<{ content: string }>)[0]!.content;
        assert.equal(typeof instructions, "string");
        assert.ok((instructions as string).includes(HTML_DESIGN_MEDIA_GUIDANCE), "both planning and implementation need the same available asset paths and usage boundaries");
        assertNoSvgBodies(body);
        const text = JSON.stringify(isHtmlDesignRequest(body) ? brief : mediaSource());
        return Response.json(protocol === "openai-responses" ? { output: [{ content: [{ type: "output_text", text }] }] } : { choices: [{ message: { content: text } }] });
      },
    });
    const result = await provider.generate(input);
    assert.equal(requests.length, 2);
    assert.deepEqual(result.designBrief, brief);
    assert.equal(result.document.kind, "html");
    if (result.document.kind !== "html") throw new Error("HTML required");
    assertSelectedMedia(result.document);
    assert.deepEqual(result.document.files.slice(0, mediaSource().files.length), mediaSource().files, "host materialization must preserve the model's authored source");
  });
}

test("Copilot discovers metadata outside app and prepares the same real assets for preview and submission", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "canvas-media-workspace-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "workspace"), skillsDirectory = join(root, "skills");
  await prepareToolWorkspace(directory, skillsDirectory, input);
  const catalog = await readFile(join(directory, "asset-catalog.txt"), "utf8");
  assert.equal(catalog, HTML_DESIGN_MEDIA_CATALOG);
  for (const path of selectedPaths) assert.ok(catalog.includes(path));
  assertNoSvgBodies(catalog);
  assert.deepEqual(await readdir(join(directory, "app")), []);
  const skill = await readFile(join(skillsDirectory, "canvas-artifact", "SKILL.md"), "utf8");
  assert.match(skill, /asset-catalog\.txt/u);
  assert.match(skill, /grep\/view/u);
  assert.ok(skill.includes(HTML_DESIGN_MEDIA_GUIDANCE));
  const source = mediaSource();
  await writeFile(join(directory, "artifact.json"), JSON.stringify({ ...source, files: [] }));
  for (const file of source.files) await writeFile(join(directory, "app", file.path), file.content);
  const document = await readWorkspaceArtifact(directory, "artifact.json", input);
  assert.equal(document.kind, "html");
  if (document.kind !== "html") throw new Error("HTML required");
  assertSelectedMedia(document);
  assert.ok(!document.files.some(file => file.path === "asset-catalog.txt"));
  assert.match(renderHtmlPrototypeHtml(document), /canvas-assets\/avatars\/notionists-01\.svg/u);
  assert.deepEqual(await readWorkspaceArtifact(directory, "artifact.json", input), document, "preview and final submission must resolve identical canonical assets");
  const direct = buildDocument(source, input) as HtmlPrototypeDocument;
  assert.deepEqual(new Map(document.files.map(file => [file.path, file.content])), new Map(direct.files.map(file => [file.path, file.content])), "file tools and direct providers must use the same materializer");
});

test("HTML edits preserve omitted assets and keep their SVG bodies out of model context", async (context) => {
  const original = buildDocument(mediaSource(), input) as HtmlPrototypeDocument;
  const editInput = { ...input, intent: "Change only the heading", artifactEdit: { document: original, scope: "prototype" as const, semanticObjectIds: [] } };
  const candidate = prototypeModelContextDocument(original) as HtmlPrototypeDocument;
  assertNoSvgBodies(candidate);
  assertNoSvgBodies(prototypeGenerationRequest(editInput));
  assert.throws(() => buildDocument(candidate, editInput), /no effective changes/u);
  candidate.files = candidate.files.map(file => file.path === "index.html" ? { ...file, content: file.content.replace("Time for something new", "Meet your community") } : file);
  const edited = buildDocument(candidate, editInput) as HtmlPrototypeDocument;
  assertSelectedMedia(edited);
  assert.deepEqual(edited.files.filter(file => file.path.startsWith("canvas-assets/")), original.files.filter(file => file.path.startsWith("canvas-assets/")));

  const root = await mkdtemp(join(tmpdir(), "canvas-media-edit-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "workspace");
  await prepareToolWorkspace(directory, join(root, "skills"), editInput);
  assert.equal(await readFile(join(directory, "asset-catalog.txt"), "utf8"), HTML_DESIGN_MEDIA_CATALOG);
  assertNoSvgBodies(JSON.parse(await readFile(join(directory, "artifact.json"), "utf8")));
  assert.equal(await readFile(join(directory, "app", avatarPath), "utf8"), HTML_DESIGN_MEDIA_ASSETS[avatarPath]!.svg);
  await writeFile(join(directory, "app", "index.html"), candidate.files.find(file => file.path === "index.html")!.content);
  assert.deepEqual(await readWorkspaceArtifact(directory, "artifact.json", editInput), edited);
});

test("adding media to a legacy App preserves old notices and adds each new family notice", () => {
  const original = htmlAppDocument(input.prototypeId, input.now);
  const legacyNotice = { path: "canvas-assets/LICENSES.txt", content: "Unmodified earlier font and icon notices.\n" };
  original.files.push(legacyNotice);
  const candidate = { ...original, files: mediaSource().files };
  const edited = buildDocument(candidate, { ...input, artifactEdit: { document: original, scope: "prototype", semanticObjectIds: [] } }) as HtmlPrototypeDocument;
  assertSelectedMedia(edited);
  assert.equal(edited.files.find(file => file.path === legacyNotice.path)?.content, legacyNotice.content);
  assert.equal(edited.prototypeId, original.prototypeId);
  assert.equal(edited.createdAt, original.createdAt);
});

test("diagrams and existing node UI receive no HTML media catalog", async (context) => {
  const nodeDocument = createUiReferencePrototype({ scenario: "booking", preset: "web", prototypeId: input.prototypeId, now: input.now });
  const inputs = [
    { ...input, kind: "architecture" as const },
    { ...input, artifactEdit: { document: nodeDocument, scope: "prototype" as const, semanticObjectIds: [] } },
  ];
  const root = await mkdtemp(join(tmpdir(), "canvas-media-scope-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  for (const [index, generationInput] of inputs.entries()) {
    assert.ok(!prototypeGenerationInstructions(generationInput).includes(HTML_DESIGN_MEDIA_GUIDANCE));
    const directory = join(root, String(index));
    await prepareToolWorkspace(directory, join(directory, "skills"), generationInput);
    await assert.rejects(access(join(directory, "asset-catalog.txt")), { code: "ENOENT" });
  }
});

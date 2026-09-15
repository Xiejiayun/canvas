import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createUiReferencePrototype, MAX_HTML_APP_BYTES, MAX_HTML_APP_FILES, type HtmlPrototypeDocument } from "@societas/prototype-artifacts";
import { buildDocument, OpenAiPrototypeGenerationProvider, prototypeGenerationInstructions } from "../src/prototype-generation-provider.js";
import { prepareToolWorkspace, readWorkspaceArtifact } from "../src/copilot-tool-workspace.js";
import { UI_UX_PRO_MAX_LICENSE } from "../src/ui-ux-pro-max-data.js";
import { formatUiUxProMaxContext, UI_UX_PRO_MAX_LICENSE_PATH, UI_UX_PRO_MAX_STYLE_REFERENCE } from "../src/ui-ux-pro-max.js";
import { buildUiDeliverable } from "../src/ui-deliverable.js";
import { htmlAppDocument, htmlAppResponse } from "./fixtures/html-app.js";
import { htmlDesignBriefFixture, isHtmlDesignRequest } from "./fixtures/html-design.js";

const input = { kind: "web" as const, prototypeId: "offline-design-reference", intent: "Design a glassmorphism music discovery App", now: "2026-09-15T00:00:00.000Z" };

for (const protocol of ["openai-responses", "openai-chat-completions"] as const) {
  test(`${protocol} supplies the offline style index before planning and the chosen direction before implementation`, async () => {
    const brief = htmlDesignBriefFixture({ visualDirection: "Glassmorphism with translucent layered surfaces, dark purple backgrounds and clear sans-serif music labels.", audience: "Listeners discovering independent artists.", primaryTask: "Browse new music and select an album." });
    const requests: Record<string, unknown>[] = [];
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        requests.push(body);
        const prompt = protocol === "openai-responses" ? body["input"] : (body["messages"] as Array<{ content: string }>)[1]!.content;
        assert.equal(typeof prompt, "string");
        if (isHtmlDesignRequest(body)) {
          assert.ok((prompt as string).includes(formatUiUxProMaxContext(input.intent, { includeStyleIndex: true, preserveExistingDesign: false })));
          assert.match(prompt as string, /Glassmorphism/iu);
        } else {
          assert.ok((prompt as string).includes(formatUiUxProMaxContext([brief.visualDirection, brief.audience, brief.primaryTask].join("\n"), { preserveExistingDesign: false })));
          assert.match(JSON.stringify(body), /UI UX Pro Max/u);
        }
        const text = JSON.stringify(isHtmlDesignRequest(body) ? brief : htmlAppResponse());
        return Response.json(protocol === "openai-responses" ? { output: [{ content: [{ type: "output_text", text }] }] } : { choices: [{ message: { content: text } }] });
      },
    });
    const result = await provider.generate(input);
    assert.equal(requests.length, 2);
    assert.deepEqual(result.designBrief, brief);
    assert.equal(result.document.kind, "html");
  });
}

test("Copilot receives actual offline reference files outside the canonical App and needs no shell", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "canvas-ui-ux-reference-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "workspace"), skillsDirectory = join(root, "skills");
  await prepareToolWorkspace(directory, skillsDirectory, input);
  assert.equal(await readFile(join(directory, "design-catalog.txt"), "utf8"), UI_UX_PRO_MAX_STYLE_REFERENCE);
  assert.equal(await readFile(join(directory, "ui-ux-pro-max-LICENSE.txt"), "utf8"), UI_UX_PRO_MAX_LICENSE);
  assert.deepEqual(await readdir(join(directory, "app")), []);
  const skill = await readFile(join(skillsDirectory, "canvas-artifact", "SKILL.md"), "utf8");
  assert.match(skill, /design-catalog\.txt/u);
  assert.match(skill, /grep\/view/u);
  assert.match(skill, /Terminal execution is unavailable/u);
  const source = htmlAppResponse();
  await writeFile(join(directory, "artifact.json"), JSON.stringify({ ...source, files: [] }));
  for (const file of source.files) await writeFile(join(directory, "app", file.path), file.content);
  const document = await readWorkspaceArtifact(directory, "artifact.json", input);
  assert.equal(document.kind, "html");
  if (document.kind !== "html") throw new Error("HTML required");
  assert.ok(document.files.some(file => file.path === UI_UX_PRO_MAX_LICENSE_PATH));
  assert.ok(document.files.every(file => !["design-catalog.txt", "design-context.md"].includes(file.path)));
});

test("new Apps without fonts or icons carry the exact copyright notice into ZIP and HTML exports", () => {
  const source = htmlAppResponse();
  const document = buildDocument(source, input);
  assert.equal(document.kind, "html");
  if (document.kind !== "html") throw new Error("HTML required");
  const notice = document.files.find(file => file.path === UI_UX_PRO_MAX_LICENSE_PATH);
  assert.ok(notice);
  assert.equal(notice.content, UI_UX_PRO_MAX_LICENSE);
  assert.deepEqual(document.files.filter(file => file.path !== UI_UX_PRO_MAX_LICENSE_PATH), source.files);
  const deliverable = buildUiDeliverable({ artifactId: document.prototypeId, projectId: "design-project", revisionId: "design-revision", revisionNumber: 1, status: "draft", document, contentHash: createHash("sha256").update(JSON.stringify(document)).digest("hex"), createdAt: input.now, createdBy: "design-test" });
  const entries = zipTextEntries(deliverable.zip.bytes);
  assert.equal(entries.get(UI_UX_PRO_MAX_LICENSE_PATH), notice.content);
  const html = deliverable.html.bytes.toString("utf8");
  assert.ok(html.includes(UI_UX_PRO_MAX_LICENSE_PATH));
  assert.ok(html.includes(JSON.stringify(notice.content).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e").replaceAll("&", "\\u0026")));
});

test("HTML edits preserve existing copyright bytes and do not convert a no-op into a change", () => {
  const withNotice = buildDocument(htmlAppResponse(), input);
  assert.equal(withNotice.kind, "html");
  if (withNotice.kind !== "html") throw new Error("HTML required");
  const legacy = htmlAppDocument(input.prototypeId, input.now);
  for (const original of [withNotice, legacy]) {
    const editInput = { ...input, intent: "Change only the heading", artifactEdit: { document: original, scope: "prototype" as const, semanticObjectIds: [] } };
    const unchanged = { ...original, files: original.files.filter(file => !file.path.startsWith("canvas-assets/")) };
    assert.throws(() => buildDocument(unchanged, editInput), /no effective changes/u);
    const changed = structuredClone(unchanged);
    changed.files[0]!.content = changed.files[0]!.content.replace("Time for something new", "Discover your next album");
    const result = buildDocument(changed, editInput) as HtmlPrototypeDocument;
    assert.deepEqual(result.files.filter(file => file.path.startsWith("canvas-assets/")), original.files.filter(file => file.path.startsWith("canvas-assets/")));
    assert.ok(prototypeGenerationInstructions(editInput).includes(formatUiUxProMaxContext(editInput.intent, { preserveExistingDesign: true })));
  }
  const corruptNotice = structuredClone(withNotice);
  corruptNotice.files.find(file => file.path === UI_UX_PRO_MAX_LICENSE_PATH)!.content = "placeholder";
  const editInput = { ...input, intent: "Change only the heading", artifactEdit: { document: withNotice, scope: "prototype" as const, semanticObjectIds: [] } };
  assert.throws(() => buildDocument(corruptNotice, editInput), /no effective changes/u);
  corruptNotice.files[0]!.content = corruptNotice.files[0]!.content.replace("Time for something new", "Discover your next album");
  const repaired = buildDocument(corruptNotice, editInput) as HtmlPrototypeDocument;
  assert.equal(repaired.files.find(file => file.path === UI_UX_PRO_MAX_LICENSE_PATH)?.content, UI_UX_PRO_MAX_LICENSE);
});

test("copyright notices count toward both portable App source budgets", () => {
  const source = { ...htmlAppResponse(), files: [{ path: "index.html", content: "<!doctype html><title>Events</title><p>Events</p>" }] };
  const atLimit = { ...source, files: [...source.files, ...Array.from({ length: MAX_HTML_APP_FILES - 2 }, (_, index) => ({ path: `notes-${index}.txt`, content: "" }))] };
  assert.equal((buildDocument(atLimit, input) as HtmlPrototypeDocument).files.length, MAX_HTML_APP_FILES);
  assert.throws(() => buildDocument({ ...atLimit, files: [...atLimit.files, { path: "extra.txt", content: "" }] }, input), /exceeds 64 source files/u);
  assert.throws(() => buildDocument({ ...source, files: [...source.files, { path: "notes.txt", content: "x".repeat(MAX_HTML_APP_BYTES - 500) }] }, input), /exceeds 2048 KiB/u);
});

test("diagrams and existing node UI do not receive HTML design references", async (context) => {
  const diagramInput = { ...input, kind: "architecture" as const };
  assert.doesNotMatch(prototypeGenerationInstructions(diagramInput), /UI UX Pro Max/u);
  const original = createUiReferencePrototype({ scenario: "booking", preset: "web", prototypeId: input.prototypeId, now: input.now });
  assert.doesNotMatch(prototypeGenerationInstructions({ ...input, artifactEdit: { document: original, scope: "prototype", semanticObjectIds: [] } }), /UI UX Pro Max/u);
  const root = await mkdtemp(join(tmpdir(), "canvas-diagram-design-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "workspace"));
  await prepareToolWorkspace(join(root, "workspace"), join(root, "skills"), diagramInput);
  await assert.rejects(access(join(root, "workspace", "design-catalog.txt")), { code: "ENOENT" });
});

function zipTextEntries(zip: Buffer): Map<string, string> {
  const entries = new Map<string, string>();
  let offset = 0;
  while (zip.readUInt32LE(offset) === 0x04034b50) {
    const size = zip.readUInt32LE(offset + 18), nameLength = zip.readUInt16LE(offset + 26), extraLength = zip.readUInt16LE(offset + 28);
    const name = zip.subarray(offset + 30, offset + 30 + nameLength).toString("utf8");
    const start = offset + 30 + nameLength + extraLength;
    entries.set(name, zip.subarray(start, start + size).toString("utf8"));
    offset = start + size;
  }
  return entries;
}

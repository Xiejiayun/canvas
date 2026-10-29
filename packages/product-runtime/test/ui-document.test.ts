import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  generateDemoPrototype,
  type PrototypeArtifactRevisionRecord,
} from "@societas/prototype-artifacts";

import {
  buildUiDocument,
  UI_DOCUMENT_BUILDER_VERSION,
  UI_DOCUMENT_MEDIA_TYPE,
} from "../src/index.js";

const NOW = "2026-08-01T06:00:00.000Z";

function revision(kind: "web" | "diagram" = "web"): PrototypeArtifactRevisionRecord {
  const document = generateDemoPrototype({ kind, prototypeId: "prototype-1", intent: "Incident command workspace", now: NOW });
  return {
    revisionId: "revision-1",
    artifactId: "artifact-1",
    projectId: "project-1",
    revisionNumber: 1,
    status: "kept",
    document,
    contentHash: createHash("sha256").update(JSON.stringify(document)).digest("hex"),
    createdBy: "human-1",
    createdAt: NOW,
  };
}

function archiveEntries(bytes: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  let offset = 0;
  while (bytes.readUInt32LE(offset) === 0x04034b50) {
    assert.equal(bytes.readUInt16LE(offset + 8), 0, "entries use deterministic store mode");
    assert.equal(bytes.readUInt16LE(offset + 10), 0, "entries use a fixed time");
    assert.equal(bytes.readUInt16LE(offset + 12), 0x0021, "entries use 1980-01-01");
    const size = bytes.readUInt32LE(offset + 18);
    const nameLength = bytes.readUInt16LE(offset + 26);
    const extraLength = bytes.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLength + extraLength;
    const name = bytes.subarray(nameStart, nameStart + nameLength).toString("utf8");
    entries.set(name, bytes.subarray(dataStart, dataStart + size));
    offset = dataStart + size;
  }
  assert.equal(bytes.readUInt32LE(offset), 0x02014b50, "ZIP has a central directory");
  assert.equal(bytes.readUInt32LE(bytes.length - 22), 0x06054b50, "ZIP has an end record");
  assert.equal(bytes.readUInt16LE(bytes.length - 12), entries.size);
  return entries;
}

test("UI document is deterministic editable OOXML with native navigation, styles, lists, and component tables", () => {
  const first = buildUiDocument(revision());
  const second = buildUiDocument(revision());
  assert.deepEqual(first, second);
  assert.equal(first.builderVersion, UI_DOCUMENT_BUILDER_VERSION);
  assert.equal(first.mediaType, UI_DOCUMENT_MEDIA_TYPE);
  assert.equal(first.filename, "incident-command-workspace.docx");
  assert.equal(first.sourcePageCount, 3);
  assert.equal(first.canvasWidthPx, 1_440);
  assert.equal(first.canvasHeightPx, 1_024);
  assert.equal(first.contentHash, `sha256:${createHash("sha256").update(first.bytes).digest("hex")}`);

  const entries = archiveEntries(first.bytes);
  assert.deepEqual([...entries.keys()], first.entries);
  for (const path of [
    "[Content_Types].xml",
    "_rels/.rels",
    "docProps/app.xml",
    "docProps/core.xml",
    "docProps/custom.xml",
    "word/_rels/document.xml.rels",
    "word/document.xml",
    "word/footer1.xml",
    "word/numbering.xml",
    "word/styles.xml",
    "word/theme/theme1.xml",
  ]) assert.ok(entries.has(path), `${path} is present`);

  const document = entries.get("word/document.xml")!.toString("utf8");
  assert.match(document, /<w:t xml:space="preserve">Incident command workspace<\/w:t>/u);
  assert.match(document, /<w:bookmarkStart w:id="0" w:name="canvas_navigation"\/>/u);
  assert.match(document, /<w:bookmarkStart w:id="1" w:name="canvas_page_1"\/>/u);
  assert.match(document, /<w:hyperlink w:anchor="canvas_page_2" w:history="1">/u);
  assert.match(document, /Page ID: prototype-1:page:1/u);
  assert.match(document, /Component ID: root/u);
  assert.doesNotMatch(document, /Component ID: prototype-1:page:1:root/u);
  assert.equal((document.match(/<w:tbl>/gu) ?? []).length, 3);
  assert.equal((document.match(/<w:tblHeader\/>/gu) ?? []).length, 3);
  assert.equal((document.match(/<w:cantSplit\/>/gu) ?? []).length, 42);
  assert.equal((document.match(/<w:tblW w:w="9360" w:type="dxa"\/>/gu) ?? []).length, 3);
  assert.equal((document.match(/<w:tblInd w:w="120" w:type="dxa"\/>/gu) ?? []).length, 3);
  assert.match(document, /<w:gridCol w:w="1440"\/><w:gridCol w:w="4320"\/><w:gridCol w:w="1800"\/><w:gridCol w:w="1800"\/>/u);
  assert.doesNotMatch(document, /<w:drawing|<v:shape/u, "the handoff remains native editable text and tables");

  const styles = entries.get("word/styles.xml")!.toString("utf8");
  assert.match(styles, /w:styleId="Normal" w:default="1"/u);
  assert.match(styles, /w:styleId="Heading1"[\s\S]*?<w:spacing w:before="320" w:after="160"\/>/u);
  assert.match(styles, /w:styleId="Callout"[\s\S]*?<w:shd w:val="clear" w:color="auto" w:fill="F4F6F9"\/>/u);
  const numbering = entries.get("word/numbering.xml")!.toString("utf8");
  assert.match(numbering, /<w:numFmt w:val="decimal"\/><w:lvlText w:val="%1\."\/>/u);
  assert.match(numbering, /<w:ind w:left="720" w:hanging="360"\/>/u);
  assert.match(entries.get("word/footer1.xml")!.toString("utf8"), /<w:fldSimple w:instr="PAGE">/u);
  assert.match(entries.get("docProps/custom.xml")!.toString("utf8"), /CanvasSourceContentHash/u);
  assert.match(entries.get("docProps/custom.xml")!.toString("utf8"), /CanvasSourcePageCount/u);
});

test("UI document preserves Unicode and XML whitespace while removing forbidden metadata characters", () => {
  const input = revision();
  input.artifactId = `文档😀\t\n\r<&>${String.fromCharCode(...Array.from({ length: 32 }, (_, code) => code).filter(code => ![9, 10, 13].includes(code)), 0xFFFE, 0xFFFF)}`;
  const properties = archiveEntries(buildUiDocument(input).bytes).get("docProps/custom.xml")!.toString("utf8");
  assert.ok(properties.includes("<vt:lpwstr>文档😀\t\n\r&lt;&amp;&gt;</vt:lpwstr>"));
});

test("UI document fails closed for unsupported documents and unsafe page bounds", () => {
  assert.throws(() => buildUiDocument(revision("diagram")), /Only UI Prototype revisions/u);
  const oversized = revision();
  if (oversized.document.kind !== "ui") throw new Error("Expected UI revision");
  const firstPage = oversized.document.pages[oversized.document.pageOrder[0]!]!;
  firstPage.width = 4_033;
  assert.throws(() => buildUiDocument(oversized), /page dimensions/u);
});

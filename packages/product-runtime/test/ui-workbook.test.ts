import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  generateDemoPrototype,
  type PrototypeArtifactRevisionRecord,
} from "@societas/prototype-artifacts";

import {
  buildUiWorkbook,
  UI_WORKBOOK_BUILDER_VERSION,
  UI_WORKBOOK_MEDIA_TYPE,
} from "../src/index.js";

const NOW = "2026-08-01T10:30:00.000Z";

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

test("UI workbook is deterministic formula-bearing OOXML with editable tables and provenance", () => {
  const first = buildUiWorkbook(revision());
  const second = buildUiWorkbook(revision());
  assert.deepEqual(first, second);
  assert.equal(first.builderVersion, UI_WORKBOOK_BUILDER_VERSION);
  assert.equal(first.mediaType, UI_WORKBOOK_MEDIA_TYPE);
  assert.equal(first.filename, "incident-command-workspace.xlsx");
  assert.equal(first.sourcePageCount, 3);
  assert.equal(first.worksheetCount, 3);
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
    "xl/_rels/workbook.xml.rels",
    "xl/styles.xml",
    "xl/tables/table1.xml",
    "xl/tables/table2.xml",
    "xl/theme/theme1.xml",
    "xl/workbook.xml",
    "xl/worksheets/_rels/sheet2.xml.rels",
    "xl/worksheets/_rels/sheet3.xml.rels",
    "xl/worksheets/sheet1.xml",
    "xl/worksheets/sheet2.xml",
    "xl/worksheets/sheet3.xml",
  ]) assert.ok(entries.has(path), `${path} is present`);

  const workbook = entries.get("xl/workbook.xml")!.toString("utf8");
  assert.match(workbook, /<sheet name="Overview" sheetId="1" r:id="rId1"\/>/u);
  assert.match(workbook, /<sheet name="Pages" sheetId="2" r:id="rId2"\/>/u);
  assert.match(workbook, /<sheet name="Components" sheetId="3" r:id="rId3"\/>/u);
  assert.match(workbook, /<calcPr[^>]*calcMode="auto"[^>]*fullCalcOnLoad="1"/u);

  const overview = entries.get("xl/worksheets/sheet1.xml")!.toString("utf8");
  const pages = entries.get("xl/worksheets/sheet2.xml")!.toString("utf8");
  const components = entries.get("xl/worksheets/sheet3.xml")!.toString("utf8");
  assert.match(overview, /COUNTA\(&apos;Pages&apos;!\$A\$5:\$A\$7\)/u);
  assert.match(overview, /SUM\(&apos;Components&apos;!\$L\$5:\$L\$43\)/u);
  assert.match(overview, /<hyperlink ref="A18" location="&apos;Pages&apos;!A1"/u);
  assert.match(pages, /<pane ySplit="4" topLeftCell="A5" activePane="bottomLeft" state="frozen"\/>/u);
  assert.match(pages, /COUNTIF\(&apos;Components&apos;!\$B\$5:\$B\$43,B5\)/u);
  assert.match(pages, /COUNTIFS\(&apos;Components&apos;!\$B\$5:\$B\$43,B5,&apos;Components&apos;!\$K\$5:\$K\$43,&quot;&lt;&gt;&quot;\)/u);
  assert.match(components, /<t xml:space="preserve">prototype-1:page:1<\/t>/u);
  assert.match(components, /<t xml:space="preserve">root<\/t>/u);
  assert.doesNotMatch(components, /<t xml:space="preserve">prototype-1:page:1:root<\/t>/u);
  assert.match(components, /<f>I5\*J5<\/f><v>1474560<\/v>/u);
  assert.match(components, /<f>G5\+I5<\/f><v>1440<\/v>/u);
  assert.doesNotMatch(components, /<c r="K5"/u, "blank navigation cells are omitted so COUNTIFS treats them as empty");
  assert.match(components, /<c r="K17"[^>]*>.*<t xml:space="preserve">Projects<\/t>/u);
  assert.equal((`${overview}${pages}${components}`.match(/<f>/gu) ?? []).length, 127);
  assert.equal((components.match(/<row r="/gu) ?? []).length, 42);

  assert.match(entries.get("xl/tables/table1.xml")!.toString("utf8"), /name="PagesTable"[^>]*ref="A4:H7"/u);
  assert.match(entries.get("xl/tables/table2.xml")!.toString("utf8"), /name="ComponentsTable"[^>]*ref="A4:O43"/u);
  assert.match(entries.get("xl/styles.xml")!.toString("utf8"), /<cellXfs count="14">/u);
  assert.match(entries.get("xl/styles.xml")!.toString("utf8"), /defaultTableStyle="TableStyleMedium2"/u);
  const custom = entries.get("docProps/custom.xml")!.toString("utf8");
  assert.match(custom, /CanvasSourcePageCount/u);
  assert.match(custom, /CanvasWorksheetCount/u);
  assert.match(custom, /CanvasComponentCount/u);
  assert.ok([...entries.keys()].every((path) => !path.startsWith("xl/drawings/") && !path.startsWith("xl/media/")), "the workbook remains native cells, formulas, and tables");
});

test("UI workbook preserves Unicode and XML whitespace while removing forbidden metadata characters", () => {
  const input = revision();
  input.artifactId = `表格😀\t\n\r<&>${String.fromCharCode(...Array.from({ length: 32 }, (_, code) => code).filter(code => ![9, 10, 13].includes(code)), 0xFFFE, 0xFFFF)}`;
  const properties = archiveEntries(buildUiWorkbook(input).bytes).get("docProps/custom.xml")!.toString("utf8");
  assert.ok(properties.includes("<vt:lpwstr>表格😀\t\n\r&lt;&amp;&gt;</vt:lpwstr>"));
});

test("UI workbook fails closed for unsupported documents and unsafe page bounds", () => {
  assert.throws(() => buildUiWorkbook(revision("diagram")), /Only UI Prototype revisions/u);
  const oversized = revision();
  if (oversized.document.kind !== "ui") throw new Error("Expected UI revision");
  const firstPage = oversized.document.pages[oversized.document.pageOrder[0]!]!;
  firstPage.height = 4_097;
  assert.throws(() => buildUiWorkbook(oversized), /page dimensions/u);
});

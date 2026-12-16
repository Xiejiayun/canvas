import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  createUiReferencePrototype,
  generateDemoPrototype,
  type PrototypeArtifactRevisionRecord,
} from "@societas/prototype-artifacts";

import {
  buildUiPresentation,
  UI_PRESENTATION_BUILDER_VERSION,
  UI_PRESENTATION_MEDIA_TYPE,
} from "../src/index.js";

const NOW = "2026-08-01T03:00:00.000Z";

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

test("UI presentation is deterministic OOXML with editable native objects and slide links", () => {
  const first = buildUiPresentation(revision());
  const second = buildUiPresentation(revision());
  assert.deepEqual(first, second);
  assert.equal(first.builderVersion, UI_PRESENTATION_BUILDER_VERSION);
  assert.equal(first.mediaType, UI_PRESENTATION_MEDIA_TYPE);
  assert.equal(first.filename, "incident-command-workspace.pptx");
  assert.equal(first.pageCount, 3);
  assert.equal(first.slideWidthPx, 1_440);
  assert.equal(first.slideHeightPx, 1_024);
  assert.equal(first.contentHash, `sha256:${createHash("sha256").update(first.bytes).digest("hex")}`);

  const entries = archiveEntries(first.bytes);
  assert.deepEqual([...entries.keys()], first.entries);
  for (const path of [
    "[Content_Types].xml",
    "_rels/.rels",
    "docProps/app.xml",
    "docProps/core.xml",
    "docProps/custom.xml",
    "ppt/presentation.xml",
    "ppt/slideMasters/slideMaster1.xml",
    "ppt/slideLayouts/slideLayout1.xml",
    "ppt/theme/theme1.xml",
    "ppt/slides/slide1.xml",
    "ppt/slides/slide2.xml",
    "ppt/slides/slide3.xml",
  ]) assert.ok(entries.has(path), `${path} is present`);

  const presentation = entries.get("ppt/presentation.xml")!.toString("utf8");
  assert.equal((presentation.match(/<p:sldId /gu) ?? []).length, 3);
  assert.match(presentation, /<p:sldSz cx="13716000" cy="9753600" type="custom"\/>/u);
  const slide = entries.get("ppt/slides/slide1.xml")!.toString("utf8");
  assert.match(slide, /name="Container /u);
  assert.match(slide, /name="Text /u);
  assert.match(slide, /name="Button /u);
  assert.match(slide, /name="Input /u);
  assert.match(slide, /name="Image background /u);
  assert.match(slide, /name="Image decoration /u);
  assert.match(slide, /name="Image label /u);
  assert.match(slide, /<a:hlinkClick r:id="rId2" action="ppaction:\/\/hlinksldjump"\/>/u);
  assert.match(entries.get("ppt/slides/_rels/slide1.xml.rels")!.toString("utf8"), /Type="http:\/\/schemas\.openxmlformats\.org\/officeDocument\/2006\/relationships\/slide" Target="slide2\.xml"/u);
  assert.match(entries.get("docProps/custom.xml")!.toString("utf8"), /CanvasSourceContentHash/u);
  assert.doesNotMatch(slide, /<p:pic>|<a:blip/u, "UI elements remain editable shapes instead of flattened pictures");
});

test("UI presentation fails closed for unsupported documents and unsafe page bounds", () => {
  assert.throws(() => buildUiPresentation(revision("diagram")), /Only UI Prototype revisions/u);
  const oversized = revision();
  if (oversized.document.kind !== "ui") throw new Error("Expected UI revision");
  const firstPage = oversized.document.pages[oversized.document.pageOrder[0]!]!;
  firstPage.width = 4_033;
  assert.throws(() => buildUiPresentation(oversized), /page dimensions/u);

  const responsive = revision();
  responsive.document = createUiReferencePrototype({ scenario: "booking", preset: "mobile", prototypeId: "responsive-booking", now: NOW });
  responsive.document.pages[responsive.document.pageOrder[0]!]!.height = 5_200;
  responsive.document.name = `Booking\u0000\u0007 Deck`;
  responsive.contentHash = createHash("sha256").update(JSON.stringify(responsive.document)).digest("hex");
  const exported = buildUiPresentation(responsive);
  assert.equal(exported.slideHeightPx, 5_200);
  const entries = archiveEntries(exported.bytes);
  const coreXml = entries.get("docProps/core.xml")!.toString("utf8");
  assert.equal(coreXml.includes("\u0000"), false);
  assert.equal(coreXml.includes("\u0007"), false);
});

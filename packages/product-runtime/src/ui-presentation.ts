import { createHash } from "node:crypto";

import {
  resolveUiPresentation,
  validatePrototypeArtifactDocument,
  type PrototypeArtifactRevisionRecord,
  type UiAction,
  type UiNode,
  type UiPage,
  type UiPrototypeDocument,
} from "@societas/prototype-artifacts";

import { deterministicZip } from "./deterministic-zip.js";

export const UI_PRESENTATION_BUILDER_VERSION = "canvas-ui-pptx@1";
export const UI_PRESENTATION_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

export interface UiPresentation {
  bytes: Buffer;
  builderVersion: string;
  contentHash: string;
  sourceContentHash: string;
  filename: string;
  mediaType: typeof UI_PRESENTATION_MEDIA_TYPE;
  pageCount: number;
  slideWidthPx: number;
  slideHeightPx: number;
  entries: string[];
}

interface SlideRelationship {
  relationshipId: string;
  targetSlideNumber: number;
}

type EditableShapeNode = Exclude<UiNode, { type: "image" }>;

const EMU_PER_PIXEL = 9_525;
const FIXED_DATE = "2000-01-01T00:00:00Z";
const CUSTOM_PROPERTY_FORMAT_ID = "{D5CDD505-2E9C-101B-9397-08002B2CF9AE}";

function xml(value: string): Buffer {
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${value}`, "utf8");
}

function cleanXmlText(value: string): string {
  let result = "";
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (code === 0x09 || code === 0x0A || code === 0x0D || (code >= 0x20 && code !== 0xFFFE && code !== 0xFFFF)) {
      result += character;
    }
  }
  return result;
}

function escapeXml(value: string): string {
  return cleanXmlText(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function slug(value: string): string {
  return value.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-").replaceAll(/^-+|-+$/gu, "").slice(0, 72) || "ui-prototype";
}

function digest(bytes: Buffer): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function sourceDigest(value: string): string {
  const raw = value.replace(/^sha256:/u, "");
  if (!/^[a-f0-9]{64}$/u.test(raw)) throw new Error("UI presentation source content hash is invalid");
  return `sha256:${raw}`;
}

function emu(pixels: number): number {
  return Math.max(0, Math.round(pixels * EMU_PER_PIXEL));
}

function orderedNodes(page: UiPage): UiNode[] {
  const rank = { container: 0, image: 1, input: 2, text: 3, button: 4 } as const;
  return Object.values(page.nodes).sort((left, right) => {
    const difference = rank[left.type] - rank[right.type];
    if (difference !== 0) return difference;
    if (left.type === "container" && right.type === "container") {
      return right.width * right.height - left.width * left.height;
    }
    return left.id.localeCompare(right.id);
  });
}

function color(value: string | undefined, fallback: string): string {
  if (value === undefined) return fallback;
  const candidate = value.trim().toLowerCase();
  const shortHex = /^#([a-f0-9])([a-f0-9])([a-f0-9])$/u.exec(candidate);
  if (shortHex !== null) return `${shortHex[1]}${shortHex[1]}${shortHex[2]}${shortHex[2]}${shortHex[3]}${shortHex[3]}`.toUpperCase();
  const fullHex = /^#([a-f0-9]{6})(?:[a-f0-9]{2})?$/u.exec(candidate);
  if (fullHex !== null) return fullHex[1]!.toUpperCase();
  const rgb = /^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})(?:\s*[,/]\s*[\d.]+%?)?\s*\)$/u.exec(candidate);
  if (rgb !== null) {
    const channels = rgb.slice(1, 4).map((channel) => Math.max(0, Math.min(255, Number(channel))));
    return channels.map((channel) => channel.toString(16).padStart(2, "0")).join("").toUpperCase();
  }
  const named: Readonly<Record<string, string>> = {
    black: "000000",
    blue: "0000FF",
    gray: "808080",
    grey: "808080",
    red: "FF0000",
    transparent: fallback,
    white: "FFFFFF",
  };
  return named[candidate] ?? fallback;
}

function solidFill(hex: string): string {
  return `<a:solidFill><a:srgbClr val="${hex}"/></a:solidFill>`;
}

function transparentSolidFill(hex: string, opacity: number): string {
  return `<a:solidFill><a:srgbClr val="${hex}"><a:alpha val="${Math.round(opacity * 100_000)}"/></a:srgbClr></a:solidFill>`;
}

function line(hex: string | undefined, widthPixels = 1): string {
  return hex === undefined
    ? "<a:ln><a:noFill/></a:ln>"
    : `<a:ln w="${emu(widthPixels)}">${solidFill(hex)}<a:prstDash val="solid"/></a:ln>`;
}

function transform(x: number, y: number, width: number, height: number): string {
  return `<a:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(width)}" cy="${emu(height)}"/></a:xfrm>`;
}

function nonVisual(
  id: number,
  name: string,
  description: string | undefined,
  hyperlinkRelationshipId: string | undefined,
): string {
  const descriptionAttribute = description === undefined ? "" : ` descr="${escapeXml(description)}"`;
  const hyperlink = hyperlinkRelationshipId === undefined
    ? ""
    : `<a:hlinkClick r:id="${hyperlinkRelationshipId}" action="ppaction://hlinksldjump"/>`;
  return `<p:nvSpPr><p:cNvPr id="${id}" name="${escapeXml(name)}"${descriptionAttribute}>${hyperlink}</p:cNvPr><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>`;
}

function textBody(
  text: string,
  options: {
    color: string;
    fontSizePx: number;
    bold?: boolean;
    align?: "l" | "ctr" | "r";
    anchor?: "t" | "ctr";
    insetPx?: number;
  },
): string {
  const fontSize = Math.max(100, Math.min(40_000, Math.round(options.fontSizePx * 75)));
  const inset = emu(options.insetPx ?? 0);
  const bodyProperties = `<a:bodyPr wrap="square" rtlCol="0" anchor="${options.anchor ?? "t"}" lIns="${inset}" rIns="${inset}" tIns="${inset}" bIns="${inset}"/>`;
  const runProperties = `<a:rPr lang="en-US" sz="${fontSize}" b="${options.bold === true ? 1 : 0}" dirty="0">${solidFill(options.color)}<a:latin typeface="Arial"/><a:ea typeface="Arial"/><a:cs typeface="Arial"/></a:rPr>`;
  const paragraphs = text.split("\n").map((paragraph) => {
    const run = paragraph.length === 0 ? "" : `<a:r>${runProperties}<a:t xml:space="preserve">${escapeXml(paragraph)}</a:t></a:r>`;
    return `<a:p><a:pPr algn="${options.align ?? "l"}"/>${run}<a:endParaRPr lang="en-US" sz="${fontSize}" dirty="0"/></a:p>`;
  }).join("");
  return `<p:txBody>${bodyProperties}<a:lstStyle/>${paragraphs}</p:txBody>`;
}

function shape(
  id: number,
  name: string,
  bounds: { x: number; y: number; width: number; height: number },
  options: {
    geometry?: "ellipse" | "rect" | "roundRect";
    fill: string;
    lineColor?: string;
    text?: string;
    textColor?: string;
    fontSizePx?: number;
    bold?: boolean;
    align?: "l" | "ctr" | "r";
    anchor?: "t" | "ctr";
    insetPx?: number;
    description?: string;
    hyperlinkRelationshipId?: string;
  },
): string {
  const text = options.text === undefined
    ? ""
    : textBody(options.text, {
      color: options.textColor ?? "172033",
      fontSizePx: options.fontSizePx ?? 14,
      ...(options.bold === undefined ? {} : { bold: options.bold }),
      ...(options.align === undefined ? {} : { align: options.align }),
      ...(options.anchor === undefined ? {} : { anchor: options.anchor }),
      ...(options.insetPx === undefined ? {} : { insetPx: options.insetPx }),
    });
  return `<p:sp>${nonVisual(id, name, options.description, options.hyperlinkRelationshipId)}<p:spPr>${transform(bounds.x, bounds.y, bounds.width, bounds.height)}<a:prstGeom prst="${options.geometry ?? "rect"}"><a:avLst/></a:prstGeom>${options.fill}${line(options.lineColor)}</p:spPr>${text}</p:sp>`;
}

function describeAction(action: UiAction, pageNames: ReadonlyMap<string, string>): string {
  if (action.type === "back") return "Navigate back";
  if (action.type === "reset") return action.formId === undefined ? "Reset state" : `Reset form ${action.formId}`;
  if (action.type === "set-state") return `Set ${action.key}=${action.value}`;
  return `Submit form ${action.formId} -> ${pageNames.get(action.successPageId) ?? action.successPageId}`;
}

function nodeShape(
  node: EditableShapeNode,
  document: UiPrototypeDocument,
  pageNames: ReadonlyMap<string, string>,
  shapeId: number,
  offset: { x: number; y: number },
  hyperlinkRelationshipId: string | undefined,
): string {
  const bounds = {
    x: offset.x + node.x,
    y: offset.y + node.y,
    width: node.width,
    height: node.height,
  };
  const resolved = resolveUiPresentation(node.presentation, document.experience);
  const resolveToken = (val: string | undefined) => val?.startsWith("token:") ? String(document.experience?.tokens[val.slice(6)] ?? val) : val;
  const alignMap = { left: "l", center: "ctr", right: "r" } as const;
  if (node.type === "container") {
    const root = node.parentId === undefined;
    const bg = resolved.background ?? resolveToken(node.fill);
    const border = resolved.borderColor ?? (root ? undefined : "E2E8F0");
    return shape(shapeId, `Container ${node.id}`, bounds, {
      geometry: resolved.radius === 0 ? "rect" : root && resolved.radius === undefined ? "rect" : "roundRect",
      fill: bg === undefined ? "<a:noFill/>" : solidFill(color(bg, "FFFFFF")),
      ...(border === undefined ? {} : { lineColor: color(border, "E2E8F0") }),
    });
  }
  if (node.type === "text") {
    return shape(shapeId, `Text ${node.id}`, bounds, {
      fill: resolved.background === undefined ? "<a:noFill/>" : solidFill(color(resolved.background, "FFFFFF")),
      text: node.text,
      textColor: color(resolved.color ?? resolveToken(node.color), "172033"),
      fontSizePx: resolved.fontSize ?? node.fontSize,
      ...(resolved.fontWeight !== undefined && resolved.fontWeight >= 600 ? { bold: true } : {}),
      ...(resolved.align === undefined ? {} : { align: alignMap[resolved.align] }),
    });
  }
  if (node.type === "button") {
    const actionDescription = node.action === undefined ? undefined : describeAction(node.action, pageNames);
    return shape(shapeId, `Button ${node.id}`, bounds, {
      geometry: resolved.radius === 0 ? "rect" : "roundRect",
      fill: solidFill(color(resolved.background, "6D5CE7")),
      ...(resolved.borderColor === undefined ? {} : { lineColor: color(resolved.borderColor, "CBD5E1") }),
      text: node.label,
      textColor: color(resolved.color, "FFFFFF"),
      fontSizePx: resolved.fontSize ?? 14,
      bold: resolved.fontWeight === undefined ? true : resolved.fontWeight >= 600,
      align: resolved.align === undefined ? "ctr" : alignMap[resolved.align],
      anchor: "ctr",
      insetPx: 8,
      ...(actionDescription === undefined ? {} : { description: actionDescription }),
      ...(hyperlinkRelationshipId === undefined ? {} : { hyperlinkRelationshipId }),
    });
  }
  if (node.type === "input") {
    const labelPart = node.label ? `${node.label}${node.required ? " *" : ""}: ` : "";
    const optionsSummary = node.options?.length ? ` [${node.options.map(opt => opt.label).join(" | ")}]` : "";
    const inputText = `${labelPart}${node.placeholder}${optionsSummary}`;
    const descriptionParts = [
      node.inputType ? `Type: ${node.inputType}` : undefined,
      node.fieldName ? `Field: ${node.fieldName}` : undefined,
      node.helpText ? `Help: ${node.helpText}` : undefined,
    ].filter((part): part is string => part !== undefined);
    return shape(shapeId, `Input ${node.id}`, bounds, {
      geometry: resolved.radius === 0 ? "rect" : "roundRect",
      fill: solidFill(color(resolved.background, "FFFFFF")),
      lineColor: color(resolved.borderColor, "CBD5E1"),
      text: inputText,
      textColor: color(resolved.color, "718096"),
      fontSizePx: resolved.fontSize ?? 14,
      ...(resolved.align === undefined ? {} : { align: alignMap[resolved.align] }),
      anchor: "ctr",
      insetPx: 15,
      ...(descriptionParts.length === 0 ? {} : { description: descriptionParts.join(" · ") }),
    });
  }
  throw new Error("Unsupported editable UI presentation node");
}

function imageNodeShapes(
  node: Extract<UiNode, { type: "image" }>,
  firstShapeId: number,
  offset: { x: number; y: number },
): { nextShapeId: number; xml: string } {
  const bounds = {
    x: offset.x + node.x,
    y: offset.y + node.y,
    width: node.width,
    height: node.height,
  };
  const circleSize = Math.min(node.width, node.height) * 0.72;
  const background = shape(firstShapeId, `Image background ${node.id}`, bounds, {
    geometry: "roundRect",
    fill: "<a:gradFill flip=\"none\" rotWithShape=\"1\"><a:gsLst><a:gs pos=\"0\"><a:srgbClr val=\"E8E7FF\"/></a:gs><a:gs pos=\"52000\"><a:srgbClr val=\"D9EAF6\"/></a:gs><a:gs pos=\"100000\"><a:srgbClr val=\"F5E9F0\"/></a:gs></a:gsLst><a:lin ang=\"8700000\" scaled=\"1\"/></a:gradFill>",
    lineColor: "D8DBF4",
    description: node.alt,
  });
  const decoration = shape(firstShapeId + 1, `Image decoration ${node.id}`, {
    x: bounds.x + (bounds.width - circleSize) / 2,
    y: bounds.y + (bounds.height - circleSize) / 2,
    width: circleSize,
    height: circleSize,
  }, {
    geometry: "ellipse",
    fill: transparentSolidFill("FFFFFF", 0.2),
    lineColor: "FFFFFF",
  });
  const label = shape(firstShapeId + 2, `Image label ${node.id}`, bounds, {
    fill: "<a:noFill/>",
    text: node.alt,
    textColor: "5B6380",
    fontSizePx: 13,
    bold: true,
    align: "ctr",
    anchor: "ctr",
    insetPx: 18,
    description: node.alt,
  });
  return { nextShapeId: firstShapeId + 2, xml: `${background}${decoration}${label}` };
}

function slideXml(
  document: UiPrototypeDocument,
  page: UiPage,
  slideSize: { width: number; height: number },
  pageNumbers: ReadonlyMap<string, number>,
  pageNames: ReadonlyMap<string, string>,
): { bytes: Buffer; relationships: SlideRelationship[] } {
  const offset = {
    x: (slideSize.width - page.width) / 2,
    y: (slideSize.height - page.height) / 2,
  };
  const relationships: SlideRelationship[] = [];
  let shapeId = 2;
  const pageShape = shape(shapeId, `Page ${page.id}`, {
    x: offset.x,
    y: offset.y,
    width: page.width,
    height: page.height,
  }, { fill: solidFill("FFFFFF") });
  const nodeShapes = orderedNodes(page).filter((node) => node.width > 0 && node.height > 0).map((node) => {
    if (node.type === "image") {
      const image = imageNodeShapes(node, shapeId + 1, offset);
      shapeId = image.nextShapeId;
      return image.xml;
    }
    shapeId += 1;
    let relationshipId: string | undefined;
    if (node.type === "button") {
      const targetPageId = node.navigateToPageId ?? (node.action?.type === "submit" ? node.action.successPageId : undefined);
      if (targetPageId !== undefined) {
        const targetSlideNumber = pageNumbers.get(targetPageId);
        if (targetSlideNumber !== undefined) {
          relationshipId = `rId${relationships.length + 2}`;
          relationships.push({ relationshipId, targetSlideNumber });
        }
      }
    }
    return nodeShape(node, document, pageNames, shapeId, offset, relationshipId);
  }).join("");
  return {
    bytes: xml(`<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld name="${escapeXml(page.name)}"><p:bg><p:bgPr>${solidFill("E9EDF5")}<a:effectLst/></p:bgPr></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${pageShape}${nodeShapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`),
    relationships,
  };
}

function slideRelationships(relationships: readonly SlideRelationship[]): Buffer {
  const hyperlinks = relationships.map((relationship) => `<Relationship Id="${relationship.relationshipId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slide${relationship.targetSlideNumber}.xml"/>`).join("");
  return xml(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>${hyperlinks}</Relationships>`);
}

function contentTypes(slideCount: number): Buffer {
  const slides = Array.from({ length: slideCount }, (_, index) => `<Override PartName="/ppt/slides/slide${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join("");
  return xml(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/presProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presProps+xml"/><Override PartName="/ppt/tableStyles.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>${slides}</Types>`);
}

function rootRelationships(): Buffer {
  return xml("<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"ppt/presentation.xml\"/><Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties\" Target=\"docProps/core.xml\"/><Relationship Id=\"rId3\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties\" Target=\"docProps/app.xml\"/><Relationship Id=\"rId4\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties\" Target=\"docProps/custom.xml\"/></Relationships>");
}

function coreProperties(document: UiPrototypeDocument): Buffer {
  return xml(`<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${escapeXml(document.name)}</dc:title><dc:subject>Editable Canvas UI prototype</dc:subject><dc:creator>Canvas</dc:creator><cp:lastModifiedBy>Canvas</cp:lastModifiedBy><cp:keywords>Canvas; UI prototype; editable</cp:keywords><dc:description>Editable presentation generated from an immutable Canvas UI Prototype revision.</dc:description><cp:revision>1</cp:revision><dcterms:created xsi:type="dcterms:W3CDTF">${FIXED_DATE}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${FIXED_DATE}</dcterms:modified></cp:coreProperties>`);
}

function appProperties(slideCount: number): Buffer {
  return xml(`<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>Canvas</Application><PresentationFormat>Custom</PresentationFormat><Slides>${slideCount}</Slides><Notes>0</Notes><HiddenSlides>0</HiddenSlides><MMClips>0</MMClips><ScaleCrop>false</ScaleCrop><Company></Company><LinksUpToDate>false</LinksUpToDate><SharedDoc>false</SharedDoc><HyperlinksChanged>false</HyperlinksChanged><AppVersion>1.0</AppVersion></Properties>`);
}

function customProperties(revision: PrototypeArtifactRevisionRecord): Buffer {
  const values = [
    ["CanvasBuilderVersion", UI_PRESENTATION_BUILDER_VERSION],
    ["CanvasArtifactId", revision.artifactId],
    ["CanvasRevisionId", revision.revisionId],
    ["CanvasSourceContentHash", sourceDigest(revision.contentHash)],
  ] as const;
  const properties = values.map(([name, value], index) => `<property fmtid="${CUSTOM_PROPERTY_FORMAT_ID}" pid="${index + 2}" name="${name}"><vt:lpwstr>${escapeXml(value)}</vt:lpwstr></property>`).join("");
  return xml(`<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">${properties}</Properties>`);
}

function presentationXml(slideCount: number, slideWidthPx: number, slideHeightPx: number): Buffer {
  const slideIds = Array.from({ length: slideCount }, (_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 2}"/>`).join("");
  return xml(`<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slideIds}</p:sldIdLst><p:sldSz cx="${emu(slideWidthPx)}" cy="${emu(slideHeightPx)}" type="custom"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle><a:defPPr><a:defRPr lang="en-US"/></a:defPPr></p:defaultTextStyle></p:presentation>`);
}

function presentationRelationships(slideCount: number): Buffer {
  const slides = Array.from({ length: slideCount }, (_, index) => `<Relationship Id="rId${index + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${index + 1}.xml"/>`).join("");
  const next = slideCount + 2;
  return xml(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>${slides}<Relationship Id="rId${next}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/presProps" Target="presProps.xml"/><Relationship Id="rId${next + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/tableStyles" Target="tableStyles.xml"/><Relationship Id="rId${next + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/></Relationships>`);
}

function slideMaster(): Buffer {
  return xml("<p:sldMaster xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" xmlns:p=\"http://schemas.openxmlformats.org/presentationml/2006/main\"><p:cSld name=\"Canvas Blank\"><p:spTree><p:nvGrpSpPr><p:cNvPr id=\"1\" name=\"\"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"0\" cy=\"0\"/><a:chOff x=\"0\" y=\"0\"/><a:chExt cx=\"0\" cy=\"0\"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld><p:clrMap accent1=\"accent1\" accent2=\"accent2\" accent3=\"accent3\" accent4=\"accent4\" accent5=\"accent5\" accent6=\"accent6\" bg1=\"lt1\" bg2=\"lt2\" folHlink=\"folHlink\" hlink=\"hlink\" tx1=\"dk1\" tx2=\"dk2\"/><p:sldLayoutIdLst><p:sldLayoutId id=\"2147483649\" r:id=\"rId1\"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr algn=\"l\"><a:defRPr sz=\"3200\" b=\"1\"/></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr algn=\"l\"><a:defRPr sz=\"1800\"/></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:defPPr><a:defRPr lang=\"en-US\"/></a:defPPr></p:otherStyle></p:txStyles></p:sldMaster>");
}

function slideLayout(): Buffer {
  return xml("<p:sldLayout xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" xmlns:p=\"http://schemas.openxmlformats.org/presentationml/2006/main\" type=\"blank\" preserve=\"1\"><p:cSld name=\"Blank\"><p:spTree><p:nvGrpSpPr><p:cNvPr id=\"1\" name=\"\"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"0\" cy=\"0\"/><a:chOff x=\"0\" y=\"0\"/><a:chExt cx=\"0\" cy=\"0\"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>");
}

function theme(): Buffer {
  return xml("<a:theme xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" name=\"Canvas\"><a:themeElements><a:clrScheme name=\"Canvas\"><a:dk1><a:srgbClr val=\"172033\"/></a:dk1><a:lt1><a:srgbClr val=\"FFFFFF\"/></a:lt1><a:dk2><a:srgbClr val=\"273247\"/></a:dk2><a:lt2><a:srgbClr val=\"F5F7FB\"/></a:lt2><a:accent1><a:srgbClr val=\"6D5CE7\"/></a:accent1><a:accent2><a:srgbClr val=\"315F9A\"/></a:accent2><a:accent3><a:srgbClr val=\"5B6380\"/></a:accent3><a:accent4><a:srgbClr val=\"F59E0B\"/></a:accent4><a:accent5><a:srgbClr val=\"2E8B78\"/></a:accent5><a:accent6><a:srgbClr val=\"C25555\"/></a:accent6><a:hlink><a:srgbClr val=\"315F9A\"/></a:hlink><a:folHlink><a:srgbClr val=\"6D5CE7\"/></a:folHlink></a:clrScheme><a:fontScheme name=\"Canvas\"><a:majorFont><a:latin typeface=\"Arial\"/><a:ea typeface=\"Arial\"/><a:cs typeface=\"Arial\"/></a:majorFont><a:minorFont><a:latin typeface=\"Arial\"/><a:ea typeface=\"Arial\"/><a:cs typeface=\"Arial\"/></a:minorFont></a:fontScheme><a:fmtScheme name=\"Canvas\"><a:fillStyleLst><a:solidFill><a:schemeClr val=\"phClr\"/></a:solidFill><a:solidFill><a:schemeClr val=\"accent1\"/></a:solidFill><a:solidFill><a:schemeClr val=\"accent2\"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w=\"9525\"><a:solidFill><a:schemeClr val=\"phClr\"/></a:solidFill><a:prstDash val=\"solid\"/></a:ln><a:ln w=\"19050\"><a:solidFill><a:schemeClr val=\"phClr\"/></a:solidFill><a:prstDash val=\"solid\"/></a:ln><a:ln w=\"28575\"><a:solidFill><a:schemeClr val=\"phClr\"/></a:solidFill><a:prstDash val=\"solid\"/></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val=\"lt1\"/></a:solidFill><a:solidFill><a:schemeClr val=\"lt2\"/></a:solidFill><a:solidFill><a:schemeClr val=\"dk1\"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>");
}

function baseEntries(document: UiPrototypeDocument, revision: PrototypeArtifactRevisionRecord, slideWidthPx: number, slideHeightPx: number) {
  const slideCount = document.pageOrder.length;
  return [
    { path: "[Content_Types].xml", bytes: contentTypes(slideCount) },
    { path: "_rels/.rels", bytes: rootRelationships() },
    { path: "docProps/app.xml", bytes: appProperties(slideCount) },
    { path: "docProps/core.xml", bytes: coreProperties(document) },
    { path: "docProps/custom.xml", bytes: customProperties(revision) },
    { path: "ppt/_rels/presentation.xml.rels", bytes: presentationRelationships(slideCount) },
    { path: "ppt/presentation.xml", bytes: presentationXml(slideCount, slideWidthPx, slideHeightPx) },
    { path: "ppt/presProps.xml", bytes: xml("<p:presentationPr xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" xmlns:p=\"http://schemas.openxmlformats.org/presentationml/2006/main\"/>") },
    { path: "ppt/slideLayouts/_rels/slideLayout1.xml.rels", bytes: xml("<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster\" Target=\"../slideMasters/slideMaster1.xml\"/></Relationships>") },
    { path: "ppt/slideLayouts/slideLayout1.xml", bytes: slideLayout() },
    { path: "ppt/slideMasters/_rels/slideMaster1.xml.rels", bytes: xml("<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout\" Target=\"../slideLayouts/slideLayout1.xml\"/><Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme\" Target=\"../theme/theme1.xml\"/></Relationships>") },
    { path: "ppt/slideMasters/slideMaster1.xml", bytes: slideMaster() },
    { path: "ppt/tableStyles.xml", bytes: xml("<a:tblStyleLst xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" def=\"{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}\"/>") },
    { path: "ppt/theme/theme1.xml", bytes: theme() },
  ];
}

export function buildUiPresentation(revision: PrototypeArtifactRevisionRecord): UiPresentation {
  validatePrototypeArtifactDocument(revision.document);
  if (revision.document.kind !== "ui") throw new Error("Only UI Prototype revisions support PPTX export");
  const document = revision.document;
  if (document.pageOrder.length < 1 || document.pageOrder.length > 12) throw new Error("UI presentation supports 1 to 12 pages");
  const maxPageHeight = document.experience?.layout === "responsive" ? 8_000 : 4_096;
  let totalNodes = 0;
  let totalTextCharacters = 0;
  let slideWidthPx = 0;
  let slideHeightPx = 0;
  for (const pageId of document.pageOrder) {
    const page = document.pages[pageId]!;
    if (
      !Number.isSafeInteger(page.width)
      || !Number.isSafeInteger(page.height)
      || page.width < 240
      || page.width > 4_032
      || page.height < 240
      || page.height > maxPageHeight
    ) throw new Error("UI presentation page dimensions are outside the supported bounds");
    totalNodes += Object.keys(page.nodes).length;
    for (const node of Object.values(page.nodes)) {
      if (node.type === "text") totalTextCharacters += node.text.length;
      else if (node.type === "button") totalTextCharacters += node.label.length;
      else if (node.type === "input") {
        totalTextCharacters += node.placeholder.length + (node.label?.length ?? 0) + (node.helpText?.length ?? 0)
          + (node.options?.reduce((sum, opt) => sum + opt.label.length + opt.value.length, 0) ?? 0);
      }
      else if (node.type === "image") totalTextCharacters += node.alt.length;
    }
    slideWidthPx = Math.max(slideWidthPx, page.width);
    slideHeightPx = Math.max(slideHeightPx, page.height);
  }
  if (totalNodes > 2_000 || totalTextCharacters > 1_000_000) throw new Error("UI presentation exceeds the content budget");
  const pageNumbers = new Map(document.pageOrder.map((pageId, index) => [pageId, index + 1]));
  const pageNames = new Map(document.pageOrder.map((pageId) => [pageId, document.pages[pageId]!.name]));
  const entries = baseEntries(document, revision, slideWidthPx, slideHeightPx);
  for (const [index, pageId] of document.pageOrder.entries()) {
    const slideNumber = index + 1;
    const slide = slideXml(document, document.pages[pageId]!, { width: slideWidthPx, height: slideHeightPx }, pageNumbers, pageNames);
    entries.push({ path: `ppt/slides/slide${slideNumber}.xml`, bytes: slide.bytes });
    entries.push({ path: `ppt/slides/_rels/slide${slideNumber}.xml.rels`, bytes: slideRelationships(slide.relationships) });
  }
  const archive = deterministicZip(entries);
  if (archive.bytes.length > 25_000_000) throw new Error("UI presentation exceeds 25 MB");
  return {
    bytes: archive.bytes,
    builderVersion: UI_PRESENTATION_BUILDER_VERSION,
    contentHash: digest(archive.bytes),
    sourceContentHash: sourceDigest(revision.contentHash),
    filename: `${slug(document.name)}.pptx`,
    mediaType: UI_PRESENTATION_MEDIA_TYPE,
    pageCount: document.pageOrder.length,
    slideWidthPx,
    slideHeightPx,
    entries: archive.entries,
  };
}

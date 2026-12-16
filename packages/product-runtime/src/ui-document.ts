import { createHash } from "node:crypto";

import {
  resolveUiPresentation,
  validatePrototypeArtifactDocument,
  type PrototypeArtifactRevisionRecord,
  type UiNode,
  type UiPage,
  type UiPrototypeDocument,
} from "@societas/prototype-artifacts";

import { deterministicZip } from "./deterministic-zip.js";

export const UI_DOCUMENT_BUILDER_VERSION = "canvas-ui-docx@1";
export const UI_DOCUMENT_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export interface UiDocument {
  bytes: Buffer;
  builderVersion: string;
  contentHash: string;
  sourceContentHash: string;
  filename: string;
  mediaType: typeof UI_DOCUMENT_MEDIA_TYPE;
  sourcePageCount: number;
  canvasWidthPx: number;
  canvasHeightPx: number;
  entries: string[];
}

const FIXED_DATE = "2000-01-01T00:00:00Z";
const CUSTOM_PROPERTY_FORMAT_ID = "{D5CDD505-2E9C-101B-9397-08002B2CF9AE}";
const TABLE_WIDTH_DXA = 9_360;
const TABLE_INDENT_DXA = 120;
const TABLE_COLUMNS_DXA = [1_440, 4_320, 1_800, 1_800] as const;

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
  if (!/^[a-f0-9]{64}$/u.test(raw)) throw new Error("UI document source content hash is invalid");
  return `sha256:${raw}`;
}

function orderedNodes(page: UiPage): UiNode[] {
  return Object.values(page.nodes).sort((left, right) => (
    left.y - right.y
    || left.x - right.x
    || left.id.localeCompare(right.id)
  ));
}

function textRuns(value: string): string {
  return cleanXmlText(value).split("\n").map((line, index) => (
    `${index === 0 ? "" : "<w:br/>"}<w:t xml:space="preserve">${escapeXml(line)}</w:t>`
  )).join("");
}

function run(value: string, properties = ""): string {
  return `<w:r>${properties.length === 0 ? "" : `<w:rPr>${properties}</w:rPr>`}${textRuns(value)}</w:r>`;
}

function hyperlink(anchor: string, value: string): string {
  return `<w:hyperlink w:anchor="${escapeXml(anchor)}" w:history="1">${run(value, '<w:rStyle w:val="Hyperlink"/>')}</w:hyperlink>`;
}

function paragraph(
  value: string,
  options: {
    style?: string;
    pageBreakBefore?: boolean;
    keepNext?: boolean;
    bookmark?: { id: number; name: string };
    numberId?: number;
    children?: string;
  } = {},
): string {
  const properties = [
    options.style === undefined ? "" : `<w:pStyle w:val="${escapeXml(options.style)}"/>`,
    options.pageBreakBefore === true ? "<w:pageBreakBefore/>" : "",
    options.keepNext === true ? "<w:keepNext/>" : "",
    options.numberId === undefined ? "" : `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${options.numberId}"/></w:numPr>`,
  ].join("");
  const bookmarkStart = options.bookmark === undefined
    ? ""
    : `<w:bookmarkStart w:id="${options.bookmark.id}" w:name="${escapeXml(options.bookmark.name)}"/>`;
  const bookmarkEnd = options.bookmark === undefined ? "" : `<w:bookmarkEnd w:id="${options.bookmark.id}"/>`;
  return `<w:p>${properties.length === 0 ? "" : `<w:pPr>${properties}</w:pPr>`}${bookmarkStart}${options.children ?? run(value)}${bookmarkEnd}</w:p>`;
}

function pageBreak(): string {
  return "<w:p><w:r><w:br w:type=\"page\"/></w:r></w:p>";
}

function nodeType(node: UiNode): string {
  return node.type[0]!.toUpperCase() + node.type.slice(1);
}

function componentId(node: UiNode, page: UiPage): string {
  const prefix = `${page.id}:`;
  return node.id.startsWith(prefix) ? node.id.slice(prefix.length) : node.id;
}

function nodeContent(node: UiNode, page: UiPage): string {
  const id = componentId(node, page);
  if (node.type === "text") return `${node.text}\nComponent ID: ${id}`;
  if (node.type === "button") return `${node.label}\nComponent ID: ${id}`;
  if (node.type === "input") {
    const lines = [
      node.label ? `${node.label}${node.required ? " (required)" : ""}: ${node.placeholder}` : node.placeholder,
      ...(node.options?.length ? [`Options: ${node.options.map(opt => `${opt.label} (${opt.value})`).join(", ")}`] : []),
      ...(node.helpText ? [`Help: ${node.helpText}`] : []),
      `Component ID: ${id}`,
    ];
    return lines.join("\n");
  }
  if (node.type === "image") return `${node.alt}\nComponent ID: ${id}`;
  return `${node.layout} container with ${node.childIds.length} child${node.childIds.length === 1 ? "" : "ren"}\nComponent ID: ${id}`;
}

function nodeBounds(node: UiNode): string {
  return `x ${node.x}, y ${node.y}\n${node.width} x ${node.height} px`;
}

function nodeBehavior(document: UiPrototypeDocument, node: UiNode, pageNames: ReadonlyMap<string, string>): { text: string; anchor?: string } {
  const resolved = resolveUiPresentation(node.presentation, document.experience);
  const visibilityNote = node.visibleWhen === undefined ? "" : `; visible when ${node.visibleWhen.key} ${node.visibleWhen.operator} "${node.visibleWhen.value}"`;
  if (node.type === "button") {
    const targetPageId = node.navigateToPageId ?? (node.action?.type === "submit" ? node.action.successPageId : undefined);
    if (targetPageId !== undefined) {
      const pageName = pageNames.get(targetPageId);
      const prefix = node.action?.type === "submit" ? `Submit ${node.action.formId} -> Open` : "Open";
      return {
        text: `${prefix} ${pageName ?? targetPageId}${visibilityNote}`,
        anchor: `canvas_page_${[...pageNames.keys()].indexOf(targetPageId) + 1}`,
      };
    }
    if (node.action !== undefined) {
      const actionText = node.action.type === "back"
        ? "Navigate back"
        : node.action.type === "reset"
          ? (node.action.formId === undefined ? "Reset state" : `Reset form ${node.action.formId}`)
          : node.action.type === "set-state"
            ? `Set ${node.action.key}=${node.action.value}`
            : `Submit ${node.action.formId}`;
      return { text: `${actionText}${visibilityNote}` };
    }
    return { text: `No page navigation${visibilityNote}` };
  }
  if (node.type === "container") {
    const details = [
      node.layout,
      node.gap === undefined ? undefined : `gap ${node.gap}px`,
      node.padding === undefined ? undefined : `padding ${node.padding}px`,
      resolved.background === undefined ? undefined : `bg ${resolved.background}`,
    ].filter((value): value is string => value !== undefined);
    return { text: `${details.join("; ")}${visibilityNote}` };
  }
  if (node.type === "text") {
    const textColor = resolved.color ?? node.color;
    return { text: `${resolved.fontSize ?? node.fontSize}px${textColor === undefined ? "" : `; ${textColor}`}${visibilityNote}` };
  }
  if (node.type === "image") return { text: `${node.assetId === undefined ? "Editable image placeholder" : `Asset ${node.assetId}`}${visibilityNote}` };
  const inputDetails = [
    node.inputType ? `${node.inputType} input` : "Editable input placeholder",
    node.fieldName ? `field ${node.fieldName}` : undefined,
    node.formId ? `form ${node.formId}` : undefined,
    node.required ? "required" : undefined,
  ].filter((value): value is string => value !== undefined);
  return { text: `${inputDetails.join("; ")}${visibilityNote}` };
}

function tableCell(value: string, width: number, options: { header?: boolean; hyperlinkAnchor?: string } = {}): string {
  const style = options.header === true ? "TableHeader" : "TableBody";
  const fill = options.header === true ? '<w:shd w:val="clear" w:color="auto" w:fill="F2F4F7"/>' : "";
  const children = options.hyperlinkAnchor === undefined ? run(value) : hyperlink(options.hyperlinkAnchor, value);
  return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/><w:vAlign w:val="center"/>${fill}</w:tcPr>${paragraph("", { style, children })}</w:tc>`;
}

function componentTable(document: UiPrototypeDocument, page: UiPage, pageNames: ReadonlyMap<string, string>): string {
  const header = `<w:tr><w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>${[
    tableCell("Type", TABLE_COLUMNS_DXA[0], { header: true }),
    tableCell("Content and role", TABLE_COLUMNS_DXA[1], { header: true }),
    tableCell("Bounds", TABLE_COLUMNS_DXA[2], { header: true }),
    tableCell("Behavior", TABLE_COLUMNS_DXA[3], { header: true }),
  ].join("")}</w:tr>`;
  const rows = orderedNodes(page).map((node) => {
    const behavior = nodeBehavior(document, node, pageNames);
    return `<w:tr><w:trPr><w:cantSplit/></w:trPr>${[
      tableCell(nodeType(node), TABLE_COLUMNS_DXA[0]),
      tableCell(nodeContent(node, page), TABLE_COLUMNS_DXA[1]),
      tableCell(nodeBounds(node), TABLE_COLUMNS_DXA[2]),
      tableCell(behavior.text, TABLE_COLUMNS_DXA[3], behavior.anchor === undefined ? {} : { hyperlinkAnchor: behavior.anchor }),
    ].join("")}</w:tr>`;
  }).join("");
  return `<w:tbl><w:tblPr><w:tblStyle w:val="CanvasComponentTable"/><w:tblW w:w="${TABLE_WIDTH_DXA}" w:type="dxa"/><w:tblInd w:w="${TABLE_INDENT_DXA}" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="80" w:type="dxa"/><w:start w:w="120" w:type="dxa"/><w:bottom w:w="80" w:type="dxa"/><w:end w:w="120" w:type="dxa"/></w:tblCellMar><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="D9DEE7"/><w:left w:val="single" w:sz="4" w:space="0" w:color="D9DEE7"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="D9DEE7"/><w:right w:val="single" w:sz="4" w:space="0" w:color="D9DEE7"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="D9DEE7"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="D9DEE7"/></w:tblBorders></w:tblPr><w:tblGrid>${TABLE_COLUMNS_DXA.map((width) => `<w:gridCol w:w="${width}"/>`).join("")}</w:tblGrid>${header}${rows}</w:tbl>`;
}

function documentXml(document: UiPrototypeDocument, revision: PrototypeArtifactRevisionRecord): Buffer {
  const pageNames = new Map(document.pageOrder.map((pageId) => [pageId, document.pages[pageId]!.name]));
  const nodeCount = document.pageOrder.reduce((total, pageId) => total + Object.keys(document.pages[pageId]!.nodes).length, 0);
  const navigation = document.pageOrder.map((pageId, index) => paragraph("", {
    style: "Normal",
    numberId: 2,
    children: hyperlink(`canvas_page_${index + 1}`, `${document.pages[pageId]!.name} - ${document.pages[pageId]!.width} x ${document.pages[pageId]!.height} px`),
  })).join("");
  const sections = document.pageOrder.map((pageId, index) => {
    const page = document.pages[pageId]!;
    const navigationCount = Object.values(page.nodes).filter((node) => node.type === "button" && (node.navigateToPageId !== undefined || node.action?.type === "submit")).length;
    return `${pageBreak()}${paragraph(`Page ${index + 1}: ${page.name}`, {
      style: "Heading1",
      keepNext: true,
      bookmark: { id: index + 1, name: `canvas_page_${index + 1}` },
    })}${paragraph(`Canvas: ${page.width} x ${page.height} px | Components: ${Object.keys(page.nodes).length} | Root objects: ${page.rootNodeIds.length} | Page links: ${navigationCount}${page.state === undefined ? "" : ` | State: ${page.state}`}\nPage ID: ${page.id}`, { style: "Metadata" })}${paragraph("Component inventory", { style: "Heading2", keepNext: true })}${componentTable(document, page, pageNames)}${paragraph("", { style: "Metadata", children: hyperlink("canvas_navigation", "Back to navigation") })}`;
  }).join("");
  const experienceSummary = document.experience === undefined
    ? ""
    : [
        paragraph("Experience & design brief", { style: "Heading2", keepNext: true }),
        paragraph(`Platform: ${document.experience.platform} | Layout: ${document.experience.layout}\nAudience: ${document.experience.brief.audience}\nPrimary task: ${document.experience.brief.primaryTask}\nArt direction: ${document.experience.brief.artDirection}${document.experience.flows.length === 0 ? "" : `\nFlows: ${document.experience.flows.map(flow => `${flow.name} (${flow.entryPageId} -> ${flow.completionPageId})`).join("; ")}`}`, { style: "Metadata" }),
      ].join("");
  const body = [
    paragraph(document.name, { style: "Title", keepNext: true }),
    paragraph("Editable UI delivery specification", { style: "Subtitle", keepNext: true }),
    paragraph(`Artifact ${revision.artifactId} | Revision ${revision.revisionId} | Preset ${document.preset}`, { style: "Metadata" }),
    paragraph(`${document.pageOrder.length} source page${document.pageOrder.length === 1 ? "" : "s"} and ${nodeCount} native component record${nodeCount === 1 ? "" : "s"}. All headings, copy, lists, links, and tables remain editable in Word.`, { style: "Callout" }),
    experienceSummary,
    paragraph("Navigation", { style: "Heading1", keepNext: true, bookmark: { id: 0, name: "canvas_navigation" } }),
    navigation,
    paragraph("Provenance", { style: "Heading2", keepNext: true }),
    paragraph(`Source content hash: ${sourceDigest(revision.contentHash)}\nBuilder: ${UI_DOCUMENT_BUILDER_VERSION}\nGenerated from immutable revision ${revision.revisionId}.`, { style: "Metadata" }),
    sections,
  ].join("");
  return xml(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}<w:sectPr><w:footerReference w:type="default" r:id="rId6"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/><w:cols w:space="708"/><w:docGrid w:linePitch="360"/></w:sectPr></w:body></w:document>`);
}

function styles(): Buffer {
  const paragraphStyle = (id: string, name: string, properties: string, runProperties: string, extra = "") => `<w:style w:type="paragraph" w:styleId="${id}"${id === "Normal" ? ' w:default="1"' : ""}><w:name w:val="${name}"/>${extra}<w:pPr>${properties}</w:pPr><w:rPr>${runProperties}</w:rPr></w:style>`;
  const font = '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/>';
  return xml(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr>${font}<w:sz w:val="22"/><w:szCs w:val="22"/><w:color w:val="172033"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>${paragraphStyle("Normal", "Normal", '<w:spacing w:before="0" w:after="120" w:line="264" w:lineRule="auto"/>', `${font}<w:sz w:val="22"/><w:szCs w:val="22"/><w:color w:val="172033"/>`)}${paragraphStyle("Title", "Title", '<w:keepNext/><w:spacing w:before="0" w:after="160"/><w:outlineLvl w:val="0"/>', `${font}<w:b/><w:sz w:val="56"/><w:szCs w:val="56"/><w:color w:val="172033"/>`, '<w:basedOn w:val="Normal"/><w:next w:val="Subtitle"/><w:qFormat/>')}${paragraphStyle("Subtitle", "Subtitle", '<w:keepNext/><w:spacing w:before="0" w:after="320"/>', `${font}<w:sz w:val="28"/><w:szCs w:val="28"/><w:color w:val="5F6675"/>`, '<w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>')}${paragraphStyle("Heading1", "heading 1", '<w:keepNext/><w:keepLines/><w:spacing w:before="320" w:after="160"/><w:outlineLvl w:val="0"/>', `${font}<w:b/><w:sz w:val="32"/><w:szCs w:val="32"/><w:color w:val="2E74B5"/>`, '<w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>')}${paragraphStyle("Heading2", "heading 2", '<w:keepNext/><w:keepLines/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="1"/>', `${font}<w:b/><w:sz w:val="26"/><w:szCs w:val="26"/><w:color w:val="2E74B5"/>`, '<w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>')}${paragraphStyle("Heading3", "heading 3", '<w:keepNext/><w:keepLines/><w:spacing w:before="160" w:after="80"/><w:outlineLvl w:val="2"/>', `${font}<w:b/><w:sz w:val="24"/><w:szCs w:val="24"/><w:color w:val="1F4D78"/>`, '<w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>')}${paragraphStyle("Metadata", "Metadata", '<w:spacing w:before="0" w:after="80" w:line="240" w:lineRule="auto"/>', `${font}<w:sz w:val="20"/><w:szCs w:val="20"/><w:color w:val="5F6675"/>`, '<w:basedOn w:val="Normal"/>')}${paragraphStyle("Callout", "Callout", '<w:spacing w:before="120" w:after="120" w:line="280" w:lineRule="auto"/><w:ind w:left="180" w:right="180"/><w:shd w:val="clear" w:color="auto" w:fill="F4F6F9"/><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="2E74B5"/></w:pBdr>', `${font}<w:sz w:val="22"/><w:szCs w:val="22"/><w:color w:val="0B2545"/>`, '<w:basedOn w:val="Normal"/>')}${paragraphStyle("TableHeader", "Table Header", '<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>', `${font}<w:b/><w:sz w:val="20"/><w:szCs w:val="20"/><w:color w:val="172033"/>`, '<w:basedOn w:val="Normal"/>')}${paragraphStyle("TableBody", "Table Body", '<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>', `${font}<w:sz w:val="20"/><w:szCs w:val="20"/><w:color w:val="172033"/>`, '<w:basedOn w:val="Normal"/>')}${paragraphStyle("Footer", "Footer", '<w:spacing w:before="0" w:after="0"/><w:jc w:val="right"/>', `${font}<w:sz w:val="18"/><w:szCs w:val="18"/><w:color w:val="718096"/>`, '<w:basedOn w:val="Normal"/>')}<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:basedOn w:val="DefaultParagraphFont"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:rPr><w:color w:val="315F9A"/><w:u w:val="single"/></w:rPr></w:style><w:style w:type="table" w:styleId="CanvasComponentTable"><w:name w:val="Canvas Component Table"/><w:tblPr><w:tblCellMar><w:top w:w="80" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:bottom w:w="80" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style></w:styles>`);
}

function numbering(): Buffer {
  const level = (format: "bullet" | "decimal", text: string) => `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:tabs><w:tab w:val="num" w:pos="720"/></w:tabs><w:spacing w:after="160" w:line="280" w:lineRule="auto"/><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:color w:val="172033"/></w:rPr></w:lvl>`;
  return xml(`<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="singleLevel"/>${level("bullet", "•")}</w:abstractNum><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="singleLevel"/>${level("decimal", "%1.")}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>`);
}

function settings(): Buffer {
  return xml('<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:zoom w:percent="100"/><w:defaultTabStop w:val="720"/><w:characterSpacingControl w:val="doNotCompress"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>');
}

function fontTable(): Buffer {
  return xml('<w:fonts xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:font w:name="Calibri"><w:panose1 w:val="020F0502020204030204"/><w:charset w:val="00"/><w:family w:val="swiss"/><w:pitch w:val="variable"/></w:font></w:fonts>');
}

function theme(): Buffer {
  return xml('<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Canvas Word"><a:themeElements><a:clrScheme name="Canvas"><a:dk1><a:srgbClr val="172033"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="273247"/></a:dk2><a:lt2><a:srgbClr val="F5F7FB"/></a:lt2><a:accent1><a:srgbClr val="2E74B5"/></a:accent1><a:accent2><a:srgbClr val="315F9A"/></a:accent2><a:accent3><a:srgbClr val="5F6675"/></a:accent3><a:accent4><a:srgbClr val="F59E0B"/></a:accent4><a:accent5><a:srgbClr val="2E8B78"/></a:accent5><a:accent6><a:srgbClr val="C25555"/></a:accent6><a:hlink><a:srgbClr val="315F9A"/></a:hlink><a:folHlink><a:srgbClr val="6D5CE7"/></a:folHlink></a:clrScheme><a:fontScheme name="Canvas"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface="Calibri"/><a:cs typeface="Calibri"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface="Calibri"/><a:cs typeface="Calibri"/></a:minorFont></a:fontScheme><a:fmtScheme name="Canvas"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="accent1"/></a:solidFill><a:solidFill><a:schemeClr val="accent2"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln><a:ln w="28575"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="lt1"/></a:solidFill><a:solidFill><a:schemeClr val="lt2"/></a:solidFill><a:solidFill><a:schemeClr val="dk1"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>');
}

function footer(): Buffer {
  return xml(`<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:pPr><w:pStyle w:val="Footer"/></w:pPr>${run("Canvas UI handoff | Page ")}<w:fldSimple w:instr="PAGE"><w:r><w:rPr><w:noProof/></w:rPr><w:t>1</w:t></w:r></w:fldSimple></w:p></w:ftr>`);
}

function contentTypes(): Buffer {
  return xml('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/><Override PartName="/word/fontTable.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml"/><Override PartName="/word/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/><Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>');
}

function rootRelationships(): Buffer {
  return xml('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/><Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties" Target="docProps/custom.xml"/></Relationships>');
}

function documentRelationships(): Buffer {
  return xml('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/><Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/fontTable" Target="fontTable.xml"/><Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/><Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/></Relationships>');
}

function coreProperties(document: UiPrototypeDocument): Buffer {
  return xml(`<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${escapeXml(document.name)}</dc:title><dc:subject>Editable Canvas UI delivery specification</dc:subject><dc:creator>Canvas</dc:creator><cp:lastModifiedBy>Canvas</cp:lastModifiedBy><cp:keywords>Canvas; UI prototype; editable; specification</cp:keywords><dc:description>Editable Word specification generated from an immutable Canvas UI Prototype revision.</dc:description><cp:revision>1</cp:revision><dcterms:created xsi:type="dcterms:W3CDTF">${FIXED_DATE}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${FIXED_DATE}</dcterms:modified></cp:coreProperties>`);
}

function appProperties(): Buffer {
  return xml('<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>Canvas</Application><DocSecurity>0</DocSecurity><ScaleCrop>false</ScaleCrop><Company></Company><LinksUpToDate>false</LinksUpToDate><SharedDoc>false</SharedDoc><HyperlinksChanged>false</HyperlinksChanged><AppVersion>1.0</AppVersion></Properties>');
}

function customProperties(revision: PrototypeArtifactRevisionRecord, sourcePageCount: number, canvasWidthPx: number, canvasHeightPx: number): Buffer {
  const stringValues = [
    ["CanvasBuilderVersion", UI_DOCUMENT_BUILDER_VERSION],
    ["CanvasArtifactId", revision.artifactId],
    ["CanvasRevisionId", revision.revisionId],
    ["CanvasSourceContentHash", sourceDigest(revision.contentHash)],
  ] as const;
  const stringProperties = stringValues.map(([name, value], index) => `<property fmtid="${CUSTOM_PROPERTY_FORMAT_ID}" pid="${index + 2}" name="${name}"><vt:lpwstr>${escapeXml(value)}</vt:lpwstr></property>`).join("");
  const numericValues = [["CanvasSourcePageCount", sourcePageCount], ["CanvasWidthPx", canvasWidthPx], ["CanvasHeightPx", canvasHeightPx]] as const;
  const numericProperties = numericValues.map(([name, value], index) => `<property fmtid="${CUSTOM_PROPERTY_FORMAT_ID}" pid="${index + 6}" name="${name}"><vt:i4>${value}</vt:i4></property>`).join("");
  return xml(`<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">${stringProperties}${numericProperties}</Properties>`);
}

export function buildUiDocument(revision: PrototypeArtifactRevisionRecord): UiDocument {
  validatePrototypeArtifactDocument(revision.document);
  if (revision.document.kind !== "ui") throw new Error("Only UI Prototype revisions support DOCX export");
  const document = revision.document;
  if (document.pageOrder.length < 1 || document.pageOrder.length > 12) throw new Error("UI document supports 1 to 12 pages");
  const maxPageHeight = document.experience?.layout === "responsive" ? 8_000 : 4_096;
  let totalNodes = 0;
  let totalTextCharacters = 0;
  let canvasWidthPx = 0;
  let canvasHeightPx = 0;
  for (const pageId of document.pageOrder) {
    const page = document.pages[pageId]!;
    if (
      !Number.isSafeInteger(page.width)
      || !Number.isSafeInteger(page.height)
      || page.width < 240
      || page.width > 4_032
      || page.height < 240
      || page.height > maxPageHeight
    ) throw new Error("UI document page dimensions are outside the supported bounds");
    totalNodes += Object.keys(page.nodes).length;
    for (const node of Object.values(page.nodes)) {
      totalTextCharacters += node.id.length;
      if (node.type === "text") totalTextCharacters += node.text.length;
      else if (node.type === "button") totalTextCharacters += node.label.length;
      else if (node.type === "input") {
        totalTextCharacters += node.placeholder.length + (node.label?.length ?? 0) + (node.helpText?.length ?? 0)
          + (node.options?.reduce((sum, opt) => sum + opt.label.length + opt.value.length, 0) ?? 0);
      }
      else if (node.type === "image") totalTextCharacters += node.alt.length + (node.assetId?.length ?? 0);
    }
    canvasWidthPx = Math.max(canvasWidthPx, page.width);
    canvasHeightPx = Math.max(canvasHeightPx, page.height);
  }
  if (totalNodes > 2_000 || totalTextCharacters > 1_000_000) throw new Error("UI document exceeds the content budget");
  const sourcePageCount = document.pageOrder.length;
  const archive = deterministicZip([
    { path: "[Content_Types].xml", bytes: contentTypes() },
    { path: "_rels/.rels", bytes: rootRelationships() },
    { path: "docProps/app.xml", bytes: appProperties() },
    { path: "docProps/core.xml", bytes: coreProperties(document) },
    { path: "docProps/custom.xml", bytes: customProperties(revision, sourcePageCount, canvasWidthPx, canvasHeightPx) },
    { path: "word/_rels/document.xml.rels", bytes: documentRelationships() },
    { path: "word/document.xml", bytes: documentXml(document, revision) },
    { path: "word/fontTable.xml", bytes: fontTable() },
    { path: "word/footer1.xml", bytes: footer() },
    { path: "word/numbering.xml", bytes: numbering() },
    { path: "word/settings.xml", bytes: settings() },
    { path: "word/styles.xml", bytes: styles() },
    { path: "word/theme/theme1.xml", bytes: theme() },
  ]);
  if (archive.bytes.length > 25_000_000) throw new Error("UI document exceeds 25 MB");
  return {
    bytes: archive.bytes,
    builderVersion: UI_DOCUMENT_BUILDER_VERSION,
    contentHash: digest(archive.bytes),
    sourceContentHash: sourceDigest(revision.contentHash),
    filename: `${slug(document.name)}.docx`,
    mediaType: UI_DOCUMENT_MEDIA_TYPE,
    sourcePageCount,
    canvasWidthPx,
    canvasHeightPx,
    entries: archive.entries,
  };
}

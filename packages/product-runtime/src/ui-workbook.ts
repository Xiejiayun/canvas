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

export const UI_WORKBOOK_BUILDER_VERSION = "canvas-ui-xlsx@1";
export const UI_WORKBOOK_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export interface UiWorkbook {
  bytes: Buffer;
  builderVersion: string;
  contentHash: string;
  sourceContentHash: string;
  filename: string;
  mediaType: typeof UI_WORKBOOK_MEDIA_TYPE;
  sourcePageCount: number;
  worksheetCount: number;
  canvasWidthPx: number;
  canvasHeightPx: number;
  entries: string[];
}

const FIXED_DATE = "2000-01-01T00:00:00Z";
const CUSTOM_PROPERTY_FORMAT_ID = "{D5CDD505-2E9C-101B-9397-08002B2CF9AE}";
const WORKSHEET_COUNT = 3;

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
  if (!/^[a-f0-9]{64}$/u.test(raw)) throw new Error("UI workbook source content hash is invalid");
  return `sha256:${raw}`;
}

function orderedNodes(page: UiPage): UiNode[] {
  return Object.values(page.nodes).sort((left, right) => (
    left.y - right.y
    || left.x - right.x
    || left.id.localeCompare(right.id)
  ));
}

function componentId(node: UiNode, page: UiPage): string {
  const prefix = `${page.id}:`;
  return node.id.startsWith(prefix) ? node.id.slice(prefix.length) : node.id;
}

function nodeContent(node: UiNode): string {
  if (node.type === "text") return node.text;
  if (node.type === "button") return node.label;
  if (node.type === "input") {
    const parts = [
      node.label ? `${node.label}${node.required ? " *" : ""}: ${node.placeholder}` : node.placeholder,
      node.options?.length ? `Options: ${node.options.map(opt => opt.label).join(" | ")}` : undefined,
      node.helpText ? `Help: ${node.helpText}` : undefined,
    ].filter((part): part is string => part !== undefined);
    return parts.join(" — ");
  }
  if (node.type === "image") return node.alt;
  return `${node.layout} container with ${node.childIds.length} child${node.childIds.length === 1 ? "" : "ren"}`;
}

function nodeBehavior(document: UiPrototypeDocument, node: UiNode): string {
  const resolved = resolveUiPresentation(node.presentation, document.experience);
  if (node.type === "button") {
    if (node.navigateToPageId !== undefined) return "Open linked page";
    if (node.action !== undefined) {
      if (node.action.type === "submit") return `Submit form ${node.action.formId}`;
      if (node.action.type === "back") return "Navigate back";
      if (node.action.type === "reset") return node.action.formId === undefined ? "Reset state" : `Reset form ${node.action.formId}`;
      return `Set ${node.action.key}=${node.action.value}`;
    }
    return "No page navigation";
  }
  if (node.type === "container") {
    return [
      node.layout,
      node.gap === undefined ? undefined : `gap ${node.gap}px`,
      node.padding === undefined ? undefined : `padding ${node.padding}px`,
      resolved.background === undefined ? undefined : `bg ${resolved.background}`,
    ].filter((value): value is string => value !== undefined).join("; ");
  }
  if (node.type === "text") {
    const textColor = resolved.color ?? node.color;
    return `${resolved.fontSize ?? node.fontSize}px${textColor === undefined ? "" : `; ${textColor}`}`;
  }
  if (node.type === "image") return node.assetId === undefined ? "Editable image placeholder" : `Asset ${node.assetId}`;
  return [
    node.inputType ? `${node.inputType} input` : "Editable input placeholder",
    node.fieldName ? `field ${node.fieldName}` : undefined,
    node.required ? "required" : undefined,
  ].filter((value): value is string => value !== undefined).join("; ");
}

function stringCell(reference: string, value: string, style = 0): string {
  return `<c r="${reference}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
}

function numberCell(reference: string, value: number, style = 0): string {
  return `<c r="${reference}" s="${style}"><v>${value}</v></c>`;
}

function formulaCell(reference: string, formula: string, cachedValue: number, style = 7): string {
  return `<c r="${reference}" s="${style}"><f>${escapeXml(formula)}</f><v>${cachedValue}</v></c>`;
}

function row(index: number, cells: readonly string[], height?: number): string {
  return `<row r="${index}"${height === undefined ? "" : ` ht="${height}" customHeight="1"`}>${cells.join("")}</row>`;
}

function worksheetShell(options: {
  dimension: string;
  columns: string;
  rows: string;
  mergeCells?: readonly string[];
  freezeRows?: number;
  hyperlinks?: string;
  table?: boolean;
}): Buffer {
  const pane = options.freezeRows === undefined
    ? ""
    : `<pane ySplit="${options.freezeRows}" topLeftCell="A${options.freezeRows + 1}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A${options.freezeRows + 1}" sqref="A${options.freezeRows + 1}"/>`;
  const merges = options.mergeCells === undefined
    ? ""
    : `<mergeCells count="${options.mergeCells.length}">${options.mergeCells.map((reference) => `<mergeCell ref="${reference}"/>`).join("")}</mergeCells>`;
  return xml(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="${options.dimension}"/><sheetViews><sheetView showGridLines="0" tabSelected="0" workbookViewId="0">${pane}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="18"/><cols>${options.columns}</cols><sheetData>${options.rows}</sheetData>${merges}${options.hyperlinks ?? ""}<pageMargins left="0.25" right="0.25" top="0.5" bottom="0.5" header="0.2" footer="0.2"/><pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0" paperSize="9"/>${options.table === true ? '<tableParts count="1"><tablePart r:id="rId1"/></tableParts>' : ""}</worksheet>`);
}

function overviewSheet(document: UiPrototypeDocument, revision: PrototypeArtifactRevisionRecord, totalNodes: number, totalLinks: number): Buffer {
  const pageEnd = 4 + document.pageOrder.length;
  const componentEnd = Math.max(5, 4 + totalNodes);
  const totalArea = document.pageOrder.reduce((sum, pageId) => sum + orderedNodes(document.pages[pageId]!).reduce((pageSum, node) => pageSum + node.width * node.height, 0), 0);
  const rows = [
    row(1, [stringCell("A1", document.name, 1)], 32),
    row(2, [stringCell("A2", "Editable UI delivery workbook", 2)], 22),
    row(4, [stringCell("A4", "Workbook summary", 3)], 24),
    row(6, [stringCell("A6", "Source pages", 9), stringCell("C6", "Components", 9), stringCell("E6", "Page links", 9), stringCell("G6", "Component area", 9)], 22),
    row(7, [
      formulaCell("A7", `COUNTA('Pages'!$A$5:$A$${pageEnd})`, document.pageOrder.length, 10),
      formulaCell("C7", `SUM('Pages'!$F$5:$F$${pageEnd})`, totalNodes, 10),
      formulaCell("E7", `SUM('Pages'!$H$5:$H$${pageEnd})`, totalLinks, 10),
      formulaCell("G7", `SUM('Components'!$L$5:$L$${componentEnd})`, totalArea, 10),
    ], 34),
    row(10, [stringCell("A10", "Provenance", 3)], 24),
    row(11, [stringCell("A11", "Artifact", 4), stringCell("B11", revision.artifactId, 13)]),
    row(12, [stringCell("A12", "Revision", 4), stringCell("B12", revision.revisionId, 13)]),
    row(13, [stringCell("A13", "Source hash", 4), stringCell("B13", sourceDigest(revision.contentHash), 13)]),
    row(14, [stringCell("A14", "Builder", 4), stringCell("B14", UI_WORKBOOK_BUILDER_VERSION, 13)]),
    row(15, [stringCell("A15", "Preset", 4), stringCell("B15", document.preset, 13)]),
    row(17, [stringCell("A17", "Workbook navigation", 3)], 24),
    row(18, [stringCell("A18", "Open Pages inventory", 11), stringCell("C18", "Open Components inventory", 11)], 22),
  ].join("");
  return worksheetShell({
    dimension: "A1:H18",
    columns: '<col min="1" max="1" width="18" customWidth="1"/><col min="2" max="2" width="22" customWidth="1"/><col min="3" max="3" width="18" customWidth="1"/><col min="4" max="4" width="22" customWidth="1"/><col min="5" max="5" width="18" customWidth="1"/><col min="6" max="6" width="22" customWidth="1"/><col min="7" max="7" width="18" customWidth="1"/><col min="8" max="8" width="22" customWidth="1"/>',
    rows,
    mergeCells: ["A1:H1", "A2:H2", "A4:H4", "A6:B6", "C6:D6", "E6:F6", "G6:H6", "A7:B8", "C7:D8", "E7:F8", "G7:H8", "A10:H10", "B11:H11", "B12:H12", "B13:H13", "B14:H14", "B15:H15", "A17:H17", "A18:B18", "C18:D18"],
    hyperlinks: '<hyperlinks><hyperlink ref="A18" location="&apos;Pages&apos;!A1" display="Open Pages inventory"/><hyperlink ref="C18" location="&apos;Components&apos;!A1" display="Open Components inventory"/></hyperlinks>',
  });
}

function pagesSheet(document: UiPrototypeDocument): Buffer {
  const totalNodes = document.pageOrder.reduce((sum, pageId) => sum + Object.keys(document.pages[pageId]!.nodes).length, 0);
  const componentEnd = Math.max(5, 4 + totalNodes);
  const header = row(4, ["Page #", "Page ID", "Name", "Width px", "Height px", "Components", "Root objects", "Page links"].map((value, index) => stringCell(`${String.fromCharCode(65 + index)}4`, value, 8)), 24);
  const data = document.pageOrder.map((pageId, index) => {
    const page = document.pages[pageId]!;
    const sheetRow = index + 5;
    const linkCount = Object.values(page.nodes).filter((node) => node.type === "button" && (node.navigateToPageId !== undefined || node.action?.type === "submit")).length;
    return row(sheetRow, [
      numberCell(`A${sheetRow}`, index + 1, 6),
      stringCell(`B${sheetRow}`, page.id, 5),
      stringCell(`C${sheetRow}`, page.name, 5),
      numberCell(`D${sheetRow}`, page.width, 6),
      numberCell(`E${sheetRow}`, page.height, 6),
      formulaCell(`F${sheetRow}`, `COUNTIF('Components'!$B$5:$B$${componentEnd},B${sheetRow})`, Object.keys(page.nodes).length),
      numberCell(`G${sheetRow}`, page.rootNodeIds.length, 6),
      formulaCell(`H${sheetRow}`, `COUNTIFS('Components'!$B$5:$B$${componentEnd},B${sheetRow},'Components'!$K$5:$K$${componentEnd},"<>")`, linkCount),
    ]);
  }).join("");
  const end = 4 + document.pageOrder.length;
  return worksheetShell({
    dimension: `A1:H${end}`,
    columns: '<col min="1" max="1" width="10" customWidth="1"/><col min="2" max="2" width="36" customWidth="1"/><col min="3" max="3" width="24" customWidth="1"/><col min="4" max="8" width="14" customWidth="1"/>',
    rows: [
      row(1, [stringCell("A1", "Source pages", 1)], 32),
      row(2, [stringCell("A2", "One row per immutable UI source page. Formula columns recalculate from the Components sheet.", 2)], 22),
      header,
      data,
    ].join(""),
    mergeCells: ["A1:H1", "A2:H2"],
    freezeRows: 4,
    table: true,
  });
}

function componentsSheet(document: UiPrototypeDocument): Buffer {
  const pageNames = new Map(document.pageOrder.map((pageId) => [pageId, document.pages[pageId]!.name]));
  const headers = ["Page #", "Page ID", "Page", "Component ID", "Type", "Content", "X", "Y", "Width", "Height", "Navigate to", "Area px2", "Right", "Bottom", "Behavior"];
  const header = row(4, headers.map((value, index) => stringCell(`${String.fromCharCode(65 + index)}4`, value, 8)), 24);
  let dataRow = 5;
  const data = document.pageOrder.flatMap((pageId, pageIndex) => {
    const page = document.pages[pageId]!;
    return orderedNodes(page).map((node) => {
      const current = dataRow;
      dataRow += 1;
      const targetPageId = node.type === "button" ? (node.navigateToPageId ?? (node.action?.type === "submit" ? node.action.successPageId : undefined)) : undefined;
      const navigateTo = targetPageId !== undefined
        ? pageNames.get(targetPageId) ?? targetPageId
        : "";
      return row(current, [
        numberCell(`A${current}`, pageIndex + 1, 6),
        stringCell(`B${current}`, page.id, 5),
        stringCell(`C${current}`, page.name, 5),
        stringCell(`D${current}`, componentId(node, page), 5),
        stringCell(`E${current}`, node.type[0]!.toUpperCase() + node.type.slice(1), 5),
        stringCell(`F${current}`, nodeContent(node), 5),
        numberCell(`G${current}`, node.x, 6),
        numberCell(`H${current}`, node.y, 6),
        numberCell(`I${current}`, node.width, 6),
        numberCell(`J${current}`, node.height, 6),
        navigateTo.length === 0 ? "" : stringCell(`K${current}`, navigateTo, 5),
        formulaCell(`L${current}`, `I${current}*J${current}`, node.width * node.height),
        formulaCell(`M${current}`, `G${current}+I${current}`, node.x + node.width),
        formulaCell(`N${current}`, `H${current}+J${current}`, node.y + node.height),
        stringCell(`O${current}`, nodeBehavior(document, node), 5),
      ]);
    });
  }).join("");
  const end = Math.max(4, dataRow - 1);
  return worksheetShell({
    dimension: `A1:O${end}`,
    columns: '<col min="1" max="1" width="9" customWidth="1"/><col min="2" max="2" width="34" customWidth="1"/><col min="3" max="3" width="18" customWidth="1"/><col min="4" max="5" width="22" customWidth="1"/><col min="6" max="6" width="48" customWidth="1"/><col min="7" max="10" width="11" customWidth="1"/><col min="11" max="11" width="20" customWidth="1"/><col min="12" max="14" width="14" customWidth="1"/><col min="15" max="15" width="28" customWidth="1"/>',
    rows: [
      row(1, [stringCell("A1", "Native component inventory", 1)], 32),
      row(2, [stringCell("A2", "Page ID plus page-relative Component ID reconstructs every source object. Blue numeric cells are live formulas.", 2)], 22),
      header,
      data,
    ].join(""),
    mergeCells: ["A1:O1", "A2:O2"],
    freezeRows: 4,
    table: true,
  });
}

function tableXml(id: number, name: string, reference: string, columns: readonly string[]): Buffer {
  return xml(`<table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="${id}" name="${name}" displayName="${name}" ref="${reference}" totalsRowShown="0"><autoFilter ref="${reference}"/><tableColumns count="${columns.length}">${columns.map((column, index) => `<tableColumn id="${index + 1}" name="${escapeXml(column)}"/>`).join("")}</tableColumns><tableStyleInfo name="TableStyleMedium2" showFirstColumn="0" showLastColumn="0" showRowStripes="1" showColumnStripes="0"/></table>`);
}

function sheetRelationships(tableNumber: number): Buffer {
  return xml(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table${tableNumber}.xml"/></Relationships>`);
}

function styles(): Buffer {
  const font = (body: string) => `<font>${body}<name val="Calibri"/><family val="2"/><scheme val="minor"/></font>`;
  const thin = '<left style="thin"><color rgb="FFD9E1EA"/></left><right style="thin"><color rgb="FFD9E1EA"/></right><top style="thin"><color rgb="FFD9E1EA"/></top><bottom style="thin"><color rgb="FFD9E1EA"/></bottom><diagonal/>';
  const xf = (fontId: number, fillId: number, borderId: number, options = "") => `<xf numFmtId="${options.includes("number") ? 3 : 0}" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0" applyFont="1" applyFill="1" applyBorder="1"${options.includes("number") ? ' applyNumberFormat="1"' : ""}${options.includes("alignment") ? ' applyAlignment="1"' : ""}>${options.includes("alignment") ? '<alignment horizontal="center" vertical="center" wrapText="1"/>' : options.includes("wrap") ? '<alignment vertical="top" wrapText="1"/>' : ""}</xf>`;
  return xml(`<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="10">${font('<sz val="10"/><color rgb="FF172033"/>')}${font('<b/><sz val="22"/><color rgb="FFFFFFFF"/>')}${font('<sz val="12"/><color rgb="FF5F6675"/>')}${font('<b/><sz val="13"/><color rgb="FF1F4D78"/>')}${font('<b/><sz val="10"/><color rgb="FFFFFFFF"/>')}${font('<b/><sz val="20"/><color rgb="FF1F4D78"/>')}${font('<u/><sz val="10"/><color rgb="FF315F9A"/>')}${font('<b/><sz val="10"/><color rgb="FF172033"/>')}${font('<sz val="9"/><color rgb="FF5F6675"/>')}${font('<sz val="10"/><color rgb="FF2E74B5"/>')}</fonts><fills count="6"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1F4D78"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEAF2F8"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF3F6FA"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFFFFF"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="3"><border><left/><right/><top/><bottom/><diagonal/></border><border>${thin}</border><border><left/><right/><top/><bottom style="medium"><color rgb="FF1F4D78"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="14">${xf(0, 0, 0)}${xf(1, 2, 0, "alignment")}${xf(2, 0, 0, "wrap")}${xf(3, 3, 2, "wrap")}${xf(7, 4, 1, "wrap")}${xf(0, 0, 1, "wrap")}${xf(0, 0, 1, "number")}${xf(9, 3, 1, "number")}${xf(4, 2, 1, "alignment")}${xf(7, 3, 1, "alignment")}${xf(5, 5, 1, "number alignment")}${xf(6, 0, 0, "wrap")}${xf(8, 0, 0, "wrap")}${xf(0, 0, 0, "wrap")}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="0"/><tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/></styleSheet>`);
}

function theme(): Buffer {
  return xml('<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Canvas Workbook"><a:themeElements><a:clrScheme name="Canvas"><a:dk1><a:srgbClr val="172033"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="273247"/></a:dk2><a:lt2><a:srgbClr val="F5F7FB"/></a:lt2><a:accent1><a:srgbClr val="1F4D78"/></a:accent1><a:accent2><a:srgbClr val="2E74B5"/></a:accent2><a:accent3><a:srgbClr val="5F6675"/></a:accent3><a:accent4><a:srgbClr val="F59E0B"/></a:accent4><a:accent5><a:srgbClr val="2E8B78"/></a:accent5><a:accent6><a:srgbClr val="C25555"/></a:accent6><a:hlink><a:srgbClr val="315F9A"/></a:hlink><a:folHlink><a:srgbClr val="6D5CE7"/></a:folHlink></a:clrScheme><a:fontScheme name="Canvas"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface="Calibri"/><a:cs typeface="Calibri"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface="Calibri"/><a:cs typeface="Calibri"/></a:minorFont></a:fontScheme><a:fmtScheme name="Canvas"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="accent1"/></a:solidFill><a:solidFill><a:schemeClr val="accent2"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln><a:ln w="28575"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="lt1"/></a:solidFill><a:solidFill><a:schemeClr val="lt2"/></a:solidFill><a:solidFill><a:schemeClr val="dk1"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>');
}

function workbookXml(): Buffer {
  return xml('<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><fileVersion appName="xl" lastEdited="7" lowestEdited="7" rupBuild="24026"/><workbookPr date1904="0" defaultThemeVersion="164011"/><bookViews><workbookView xWindow="120" yWindow="120" windowWidth="24000" windowHeight="15000" activeTab="0"/></bookViews><sheets><sheet name="Overview" sheetId="1" r:id="rId1"/><sheet name="Pages" sheetId="2" r:id="rId2"/><sheet name="Components" sheetId="3" r:id="rId3"/></sheets><calcPr calcId="191029" calcMode="auto" fullCalcOnLoad="1" forceFullCalc="1"/></workbook>');
}

function workbookRelationships(): Buffer {
  return xml('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/><Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/></Relationships>');
}

function contentTypes(): Buffer {
  return xml('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/tables/table1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml"/><Override PartName="/xl/tables/table2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml"/></Types>');
}

function rootRelationships(): Buffer {
  return xml('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/><Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties" Target="docProps/custom.xml"/></Relationships>');
}

function coreProperties(document: UiPrototypeDocument): Buffer {
  return xml(`<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${escapeXml(document.name)}</dc:title><dc:subject>Editable Canvas UI delivery workbook</dc:subject><dc:creator>Canvas</dc:creator><cp:lastModifiedBy>Canvas</cp:lastModifiedBy><cp:keywords>Canvas; UI prototype; editable; workbook</cp:keywords><dc:description>Formula-bearing workbook generated from an immutable Canvas UI Prototype revision.</dc:description><cp:revision>1</cp:revision><dcterms:created xsi:type="dcterms:W3CDTF">${FIXED_DATE}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${FIXED_DATE}</dcterms:modified></cp:coreProperties>`);
}

function appProperties(): Buffer {
  return xml('<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>Canvas</Application><DocSecurity>0</DocSecurity><ScaleCrop>false</ScaleCrop><HeadingPairs><vt:vector size="2" baseType="variant"><vt:variant><vt:lpstr>Worksheets</vt:lpstr></vt:variant><vt:variant><vt:i4>3</vt:i4></vt:variant></vt:vector></HeadingPairs><TitlesOfParts><vt:vector size="3" baseType="lpstr"><vt:lpstr>Overview</vt:lpstr><vt:lpstr>Pages</vt:lpstr><vt:lpstr>Components</vt:lpstr></vt:vector></TitlesOfParts><Company></Company><LinksUpToDate>false</LinksUpToDate><SharedDoc>false</SharedDoc><HyperlinksChanged>false</HyperlinksChanged><AppVersion>1.0</AppVersion></Properties>');
}

function customProperties(revision: PrototypeArtifactRevisionRecord, sourcePageCount: number, totalNodes: number, canvasWidthPx: number, canvasHeightPx: number): Buffer {
  const strings = [
    ["CanvasBuilderVersion", UI_WORKBOOK_BUILDER_VERSION],
    ["CanvasArtifactId", revision.artifactId],
    ["CanvasRevisionId", revision.revisionId],
    ["CanvasSourceContentHash", sourceDigest(revision.contentHash)],
  ] as const;
  const stringProperties = strings.map(([name, value], index) => `<property fmtid="${CUSTOM_PROPERTY_FORMAT_ID}" pid="${index + 2}" name="${name}"><vt:lpwstr>${escapeXml(value)}</vt:lpwstr></property>`).join("");
  const numbers = [
    ["CanvasSourcePageCount", sourcePageCount],
    ["CanvasWorksheetCount", WORKSHEET_COUNT],
    ["CanvasComponentCount", totalNodes],
    ["CanvasWidthPx", canvasWidthPx],
    ["CanvasHeightPx", canvasHeightPx],
  ] as const;
  const numericProperties = numbers.map(([name, value], index) => `<property fmtid="${CUSTOM_PROPERTY_FORMAT_ID}" pid="${index + 6}" name="${name}"><vt:i4>${value}</vt:i4></property>`).join("");
  return xml(`<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">${stringProperties}${numericProperties}</Properties>`);
}

export function buildUiWorkbook(revision: PrototypeArtifactRevisionRecord): UiWorkbook {
  validatePrototypeArtifactDocument(revision.document);
  if (revision.document.kind !== "ui") throw new Error("Only UI Prototype revisions support XLSX export");
  const document = revision.document;
  if (document.pageOrder.length < 1 || document.pageOrder.length > 12) throw new Error("UI workbook supports 1 to 12 pages");
  const maxPageHeight = document.experience?.layout === "responsive" ? 8_000 : 4_096;
  let totalNodes = 0;
  let totalTextCharacters = 0;
  let canvasWidthPx = 0;
  let canvasHeightPx = 0;
  let totalLinks = 0;
  for (const pageId of document.pageOrder) {
    const page = document.pages[pageId]!;
    if (
      !Number.isSafeInteger(page.width)
      || !Number.isSafeInteger(page.height)
      || page.width < 240
      || page.width > 4_032
      || page.height < 240
      || page.height > maxPageHeight
    ) throw new Error("UI workbook page dimensions are outside the supported bounds");
    totalNodes += Object.keys(page.nodes).length;
    for (const node of Object.values(page.nodes)) {
      totalTextCharacters += node.id.length;
      if (node.type === "text") totalTextCharacters += node.text.length;
      else if (node.type === "button") {
        totalTextCharacters += node.label.length;
        if (node.navigateToPageId !== undefined || node.action?.type === "submit") totalLinks += 1;
      } else if (node.type === "input") {
        totalTextCharacters += node.placeholder.length + (node.label?.length ?? 0) + (node.helpText?.length ?? 0)
          + (node.options?.reduce((sum, opt) => sum + opt.label.length + opt.value.length, 0) ?? 0);
      }
      else if (node.type === "image") totalTextCharacters += node.alt.length + (node.assetId?.length ?? 0);
    }
    canvasWidthPx = Math.max(canvasWidthPx, page.width);
    canvasHeightPx = Math.max(canvasHeightPx, page.height);
  }
  if (totalNodes > 2_000 || totalTextCharacters > 1_000_000) throw new Error("UI workbook exceeds the content budget");
  const sourcePageCount = document.pageOrder.length;
  const pagesEnd = 4 + sourcePageCount;
  const componentsEnd = Math.max(4, 4 + totalNodes);
  const pageHeaders = ["Page #", "Page ID", "Name", "Width px", "Height px", "Components", "Root objects", "Page links"];
  const componentHeaders = ["Page #", "Page ID", "Page", "Component ID", "Type", "Content", "X", "Y", "Width", "Height", "Navigate to", "Area px2", "Right", "Bottom", "Behavior"];
  const archive = deterministicZip([
    { path: "[Content_Types].xml", bytes: contentTypes() },
    { path: "_rels/.rels", bytes: rootRelationships() },
    { path: "docProps/app.xml", bytes: appProperties() },
    { path: "docProps/core.xml", bytes: coreProperties(document) },
    { path: "docProps/custom.xml", bytes: customProperties(revision, sourcePageCount, totalNodes, canvasWidthPx, canvasHeightPx) },
    { path: "xl/_rels/workbook.xml.rels", bytes: workbookRelationships() },
    { path: "xl/styles.xml", bytes: styles() },
    { path: "xl/tables/table1.xml", bytes: tableXml(1, "PagesTable", `A4:H${pagesEnd}`, pageHeaders) },
    { path: "xl/tables/table2.xml", bytes: tableXml(2, "ComponentsTable", `A4:O${componentsEnd}`, componentHeaders) },
    { path: "xl/theme/theme1.xml", bytes: theme() },
    { path: "xl/workbook.xml", bytes: workbookXml() },
    { path: "xl/worksheets/_rels/sheet2.xml.rels", bytes: sheetRelationships(1) },
    { path: "xl/worksheets/_rels/sheet3.xml.rels", bytes: sheetRelationships(2) },
    { path: "xl/worksheets/sheet1.xml", bytes: overviewSheet(document, revision, totalNodes, totalLinks) },
    { path: "xl/worksheets/sheet2.xml", bytes: pagesSheet(document) },
    { path: "xl/worksheets/sheet3.xml", bytes: componentsSheet(document) },
  ]);
  if (archive.bytes.length > 25_000_000) throw new Error("UI workbook exceeds 25 MB");
  return {
    bytes: archive.bytes,
    builderVersion: UI_WORKBOOK_BUILDER_VERSION,
    contentHash: digest(archive.bytes),
    sourceContentHash: sourceDigest(revision.contentHash),
    filename: `${slug(document.name)}.xlsx`,
    mediaType: UI_WORKBOOK_MEDIA_TYPE,
    sourcePageCount,
    worksheetCount: WORKSHEET_COUNT,
    canvasWidthPx,
    canvasHeightPx,
    entries: archive.entries,
  };
}

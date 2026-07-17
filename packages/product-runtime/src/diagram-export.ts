import { deflateSync } from "node:zlib";

import type { DiagramPrototypeDocument } from "@societas/prototype-artifacts";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function center(node: DiagramPrototypeDocument["nodes"][string]) {
  return { x: node.x + node.width / 2, y: node.y + node.height / 2 };
}

export function diagramToSvg(document: DiagramPrototypeDocument): string {
  const width = 960;
  const height = 620;
  const edges = document.edgeOrder.map((edgeId) => {
    const edge = document.edges[edgeId];
    if (edge === undefined) return "";
    const source = document.nodes[edge.sourceNodeId];
    const target = document.nodes[edge.targetNodeId];
    if (source === undefined || target === undefined) return "";
    const from = center(source);
    const to = center(target);
    return `<g><line x1="${from.x}" y1="${from.y}" x2="${to.x}" y2="${to.y}" stroke="#596579" stroke-width="3" marker-end="url(#arrow)"/>${edge.label === undefined ? "" : `<text x="${(from.x + to.x) / 2}" y="${(from.y + to.y) / 2 - 8}" text-anchor="middle" font-family="Arial, sans-serif" font-size="13" fill="#374151">${escapeXml(edge.label)}</text>`}</g>`;
  }).join("");
  const nodes = document.nodeOrder.map((nodeId) => {
    const node = document.nodes[nodeId];
    if (node === undefined) return "";
    const radius = node.type === "database" ? 24 : 14;
    return `<g><rect x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" rx="${radius}" fill="#eef2ff" stroke="#5b63a8" stroke-width="2"/><text x="${node.x + node.width / 2}" y="${node.y + Math.min(node.height / 2 + 5, 34)}" text-anchor="middle" font-family="Arial, sans-serif" font-size="16" font-weight="600" fill="#1f2937">${escapeXml(node.label)}</text></g>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(document.name)}"><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#596579"/></marker></defs><rect width="100%" height="100%" fill="#ffffff"/>${edges}${nodes}</svg>`;
}

function crcTable(): Uint32Array {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let current = index;
    for (let bit = 0; bit < 8; bit += 1) {
      current = (current & 1) === 1 ? 0xedb88320 ^ (current >>> 1) : current >>> 1;
    }
    table[index] = current >>> 0;
  }
  return table;
}

const CRC_TABLE = crcTable();

function crc32(input: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of input) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff]!;
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const name = Buffer.from(type, "ascii");
  const length = Buffer.allocUnsafe(4);
  length.writeUInt32BE(data.length, 0);
  const checksum = Buffer.allocUnsafe(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
  return Buffer.concat([length, name, data, checksum]);
}

function setPixel(
  pixels: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  color: readonly [number, number, number, number],
): void {
  const px = Math.round(x);
  const py = Math.round(y);
  if (px < 0 || py < 0 || px >= width || py >= height) return;
  const offset = (py * width + px) * 4;
  pixels[offset] = color[0];
  pixels[offset + 1] = color[1];
  pixels[offset + 2] = color[2];
  pixels[offset + 3] = color[3];
}

function line(
  pixels: Uint8Array,
  width: number,
  height: number,
  from: { x: number; y: number },
  to: { x: number; y: number },
  color: readonly [number, number, number, number],
): void {
  const steps = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y), 1);
  for (let index = 0; index <= steps; index += 1) {
    const ratio = index / steps;
    for (let thickness = -1; thickness <= 1; thickness += 1) {
      setPixel(
        pixels,
        width,
        height,
        from.x + (to.x - from.x) * ratio,
        from.y + (to.y - from.y) * ratio + thickness,
        color,
      );
    }
  }
}

function rectangle(
  pixels: Uint8Array,
  width: number,
  height: number,
  node: DiagramPrototypeDocument["nodes"][string],
): void {
  const fill: readonly [number, number, number, number] = [238, 242, 255, 255];
  const stroke: readonly [number, number, number, number] = [91, 99, 168, 255];
  const left = Math.max(0, Math.round(node.x));
  const top = Math.max(0, Math.round(node.y));
  const right = Math.min(width - 1, Math.round(node.x + node.width));
  const bottom = Math.min(height - 1, Math.round(node.y + node.height));
  for (let y = top; y <= bottom; y += 1) {
    for (let x = left; x <= right; x += 1) {
      const border = x <= left + 2 || x >= right - 2 || y <= top + 2 || y >= bottom - 2;
      setPixel(pixels, width, height, x, y, border ? stroke : fill);
    }
  }
}

export function diagramToPng(document: DiagramPrototypeDocument): Buffer {
  const width = 960;
  const height = 620;
  const pixels = new Uint8Array(width * height * 4);
  pixels.fill(255);
  for (const edgeId of document.edgeOrder) {
    const edge = document.edges[edgeId];
    if (edge === undefined) continue;
    const source = document.nodes[edge.sourceNodeId];
    const target = document.nodes[edge.targetNodeId];
    if (source === undefined || target === undefined) continue;
    line(pixels, width, height, center(source), center(target), [89, 101, 121, 255]);
  }
  for (const nodeId of document.nodeOrder) {
    const node = document.nodes[nodeId];
    if (node !== undefined) rectangle(pixels, width, height, node);
  }

  const raw = Buffer.allocUnsafe((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * (width * 4 + 1);
    raw[rowOffset] = 0;
    Buffer.from(pixels.buffer, y * width * 4, width * 4).copy(raw, rowOffset + 1);
  }
  const header = Buffer.allocUnsafe(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

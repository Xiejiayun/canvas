import { validatePrototypeArtifactDocument, type GeneratedSourceFile, type HtmlPrototypeDocument } from "@societas/prototype-artifacts";

export function htmlSourceZip(document: HtmlPrototypeDocument): Uint8Array<ArrayBuffer> {
  validatePrototypeArtifactDocument(document);
  return sourceFilesZip(document.files);
}

export function sourceArchiveFiles(files: readonly GeneratedSourceFile[]): GeneratedSourceFile[] {
  const paths = new Set<string>();
  // Callers put canonical App files first so sidecars cannot replace them.
  return files.filter(file => {
    const path = file.path.toLowerCase();
    if (paths.has(path)) return false;
    paths.add(path);
    return true;
  });
}

/** A standard, uncompressed ZIP of validated source files works offline. */
export function sourceFilesZip(files: readonly GeneratedSourceFile[]): Uint8Array<ArrayBuffer> {
  const archiveFiles = sourceArchiveFiles(files);
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let offset = 0;
  for (const file of archiveFiles.sort((a, b) => a.path.localeCompare(b.path))) {
    const name = encoder.encode(file.path);
    const content = encoder.encode(file.content);
    let crc = 0xffffffff;
    for (const byte of content) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) === 1 ? 0xedb88320 : 0);
    }
    const checksum = (crc ^ 0xffffffff) >>> 0;
    const local = new Uint8Array(30);
    const header = new DataView(local.buffer);
    header.setUint32(0, 0x04034b50, true);
    header.setUint16(4, 20, true);
    header.setUint16(6, 0x0800, true);
    header.setUint16(12, 0x0021, true);
    header.setUint32(14, checksum, true);
    header.setUint32(18, content.length, true);
    header.setUint32(22, content.length, true);
    header.setUint16(26, name.length, true);
    parts.push(local, name, content);
    const central = new Uint8Array(46);
    const entry = new DataView(central.buffer);
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 0x031e, true);
    entry.setUint16(6, 20, true);
    entry.setUint16(8, 0x0800, true);
    entry.setUint16(14, 0x0021, true);
    entry.setUint32(16, checksum, true);
    entry.setUint32(20, content.length, true);
    entry.setUint32(24, content.length, true);
    entry.setUint16(28, name.length, true);
    entry.setUint32(38, 0x81a40000, true);
    entry.setUint32(42, offset, true);
    directory.push(central, name);
    offset += local.length + name.length + content.length;
  }
  const directorySize = directory.reduce((total, part) => total + part.length, 0);
  const end = new Uint8Array(22);
  const footer = new DataView(end.buffer);
  footer.setUint32(0, 0x06054b50, true);
  footer.setUint16(8, archiveFiles.length, true);
  footer.setUint16(10, archiveFiles.length, true);
  footer.setUint32(12, directorySize, true);
  footer.setUint32(16, offset, true);
  const result = new Uint8Array(offset + directorySize + end.length);
  let cursor = 0;
  for (const part of [...parts, ...directory, end]) { result.set(part, cursor); cursor += part.length; }
  return result;
}

export function downloadHtmlSourceZip(document: HtmlPrototypeDocument): void {
  const url = URL.createObjectURL(new Blob([htmlSourceZip(document)], { type: "application/zip" }));
  const link = window.document.createElement("a");
  link.href = url;
  link.download = `${document.name.replaceAll(/[^\p{L}\p{N}._-]+/gu, "-").slice(0, 80) || "app"}-source.zip`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

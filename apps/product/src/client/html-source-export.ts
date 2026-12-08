import { validatePrototypeArtifactDocument, type HtmlPrototypeDocument } from "@societas/prototype-artifacts";
import { sourceArchiveFiles, sourceFilesZip } from "./source-files-zip";

export { sourceArchiveFiles, sourceFilesZip };

export function htmlSourceZip(document: HtmlPrototypeDocument): Uint8Array<ArrayBuffer> {
  validatePrototypeArtifactDocument(document);
  return sourceFilesZip(document.files);
}

export function downloadHtmlSourceZip(document: HtmlPrototypeDocument): void {
  const url = URL.createObjectURL(new Blob([htmlSourceZip(document)], { type: "application/zip" }));
  const link = window.document.createElement("a");
  link.href = url;
  link.download = `${document.name.replaceAll(/[^\p{L}\p{N}._-]+/gu, "-").slice(0, 80) || "app"}-source.zip`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

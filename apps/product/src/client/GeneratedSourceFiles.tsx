import { Download } from "lucide-react";
import type { GeneratedSourceFile } from "@societas/prototype-artifacts";
import { sourceArchiveFiles, sourceFilesZip } from "./html-source-export";

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  try { link.click(); }
  finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1_000); }
}

// eslint-disable-next-line react-refresh/only-export-components -- download behavior is tested without mounting a browser UI
export function downloadGeneratedSourceFile(file: GeneratedSourceFile): void {
  downloadBlob(new Blob([file.content], { type: "text/plain;charset=utf-8" }), file.path.split("/").at(-1) ?? "source.txt");
}

// eslint-disable-next-line react-refresh/only-export-components -- download behavior is tested without mounting a browser UI
export function downloadGeneratedSourceFiles(files: readonly GeneratedSourceFile[], title?: string): void {
  const name = title?.replaceAll(/[^\p{L}\p{N}._-]+/gu, "-").slice(0, 80);
  downloadBlob(new Blob([sourceFilesZip(files)], { type: "application/zip" }), name ? `${name}-source.zip` : "generated-files.zip");
}

export function GeneratedSourceFiles({ files, title }: { files?: GeneratedSourceFile[]; title?: string }) {
  if (files === undefined || files.length === 0) return null;
  const archiveFiles = sourceArchiveFiles(files);
  return <section className="generated-source-files" aria-label="Generated files">
    <header><strong>Generated files</strong>{title === undefined ? null : <small>{title}</small>}</header>
    <button type="button" onClick={() => downloadGeneratedSourceFiles(archiveFiles, title)}><Download size={13} />Download ZIP</button>
    <details><summary>View {archiveFiles.length} file{archiveFiles.length === 1 ? "" : "s"}</summary><ul>{archiveFiles.map((file) => <li key={file.path}><code>{file.path}</code></li>)}</ul></details>
  </section>;
}

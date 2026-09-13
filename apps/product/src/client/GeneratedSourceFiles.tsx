import { Download } from "lucide-react";
import type { GeneratedSourceFile } from "@societas/prototype-artifacts";

// eslint-disable-next-line react-refresh/only-export-components -- download behavior is tested without mounting a browser UI
export function downloadGeneratedSourceFile(file: GeneratedSourceFile): void {
  const url = URL.createObjectURL(new Blob([file.content], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = file.path.split("/").at(-1) ?? "source.txt";
  document.body.append(link);
  try { link.click(); }
  finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1_000); }
}

export function GeneratedSourceFiles({ files, title }: { files?: GeneratedSourceFile[]; title?: string }) {
  if (files === undefined || files.length === 0) return null;
  return <section className="generated-source-files" aria-label="Generated files"><header><strong>Generated files</strong>{title === undefined ? null : <small>{title}</small>}</header><ul>{files.map((file) => <li key={file.path}><code>{file.path}</code><button type="button" aria-label={`Download ${file.path}`} onClick={() => downloadGeneratedSourceFile(file)}><Download size={13} />Download</button></li>)}</ul></section>;
}

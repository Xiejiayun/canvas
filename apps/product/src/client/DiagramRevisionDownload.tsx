import { useState, type ReactNode } from "react";
import { loadDiagramRevisionDownload } from "./diagram-revision-download";

export function DiagramRevisionDownload({ url, format, children }: { url: string; format: "svg" | "png"; children: ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const download = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const file = await loadDiagramRevisionDownload(url, format);
      const objectUrl = URL.createObjectURL(file.blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = file.filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1_000);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Diagram download failed.");
    } finally {
      setBusy(false);
    }
  };
  return <span><a href={url} download aria-disabled={busy} onClick={(event) => { event.preventDefault(); if (!busy) void download(); }}>{children}</a>{error === undefined ? null : <span role="alert">{error}</span>}</span>;
}

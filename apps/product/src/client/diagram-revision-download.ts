export async function loadDiagramRevisionDownload(url: string, format: "svg" | "png", fetcher: typeof fetch = fetch): Promise<{ filename: string; blob: Blob }> {
  const response = await fetcher(url, { credentials: "same-origin", headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`Diagram download failed (${response.status}).`);
  const body: unknown = await response.json();
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new Error("Diagram download returned invalid data.");
  const value = body as Record<string, unknown>;
  if (value["schemaVersion"] !== 1 || value["format"] !== format || typeof value["filename"] !== "string" || !value["filename"].endsWith(`.${format}`)) throw new Error("Diagram download returned the wrong file format.");
  const filename = value["filename"].replaceAll(/[\\/]/gu, "-");
  if (format === "svg") {
    if (typeof value["content"] !== "string" || !value["content"].startsWith("<svg ")) throw new Error("Diagram SVG is unavailable.");
    return { filename, blob: new Blob([value["content"]], { type: "image/svg+xml" }) };
  }
  if (typeof value["dataUrl"] !== "string" || !/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/u.test(value["dataUrl"])) throw new Error("Diagram PNG is unavailable.");
  const bytes = Uint8Array.from(atob(value["dataUrl"].slice("data:image/png;base64,".length)), (character) => character.charCodeAt(0));
  if (bytes.length < 8 || ![137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte)) throw new Error("Diagram PNG is invalid.");
  return { filename, blob: new Blob([bytes], { type: "image/png" }) };
}

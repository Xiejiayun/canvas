import { describe, expect, it, vi } from "vitest";
import { loadDiagramRevisionDownload } from "./diagram-revision-download";

describe("revision diagram downloads", () => {
  it("downloads SVG bytes from the versioned API envelope", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>Saved revision</text></svg>';
    const fetcher = vi.fn(async () => Response.json({ schemaVersion: 1, format: "svg", filename: "saved.svg", content: svg }));
    const result = await loadDiagramRevisionDownload("/api/projects/p/artifacts/a/revisions/r/export.svg", "svg", fetcher);
    expect(fetcher).toHaveBeenCalledWith("/api/projects/p/artifacts/a/revisions/r/export.svg", expect.objectContaining({ credentials: "same-origin" }));
    expect(result.filename).toBe("saved.svg");
    expect(result.blob.type).toBe("image/svg+xml");
    expect(await result.blob.text()).toBe(svg);
  });

  it("decodes PNG bytes instead of downloading its JSON envelope", async () => {
    const png = [137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3];
    const result = await loadDiagramRevisionDownload("/export.png", "png", async () => Response.json({ schemaVersion: 1, format: "png", filename: "saved.png", dataUrl: `data:image/png;base64,${btoa(String.fromCharCode(...png))}` }));
    expect(result.blob.type).toBe("image/png");
    expect([...new Uint8Array(await result.blob.arrayBuffer())]).toEqual(png);
  });

  it("surfaces failed authorization and malformed files without downloading them", async () => {
    await expect(loadDiagramRevisionDownload("/export.svg", "svg", async () => new Response(null, { status: 403 }))).rejects.toThrow("403");
    await expect(loadDiagramRevisionDownload("/export.svg", "svg", async () => Response.json({ schemaVersion: 1, format: "png", filename: "wrong.png" }))).rejects.toThrow("wrong file format");
    await expect(loadDiagramRevisionDownload("/export.png", "png", async () => Response.json({ schemaVersion: 1, format: "png", filename: "wrong.png", dataUrl: "data:image/png;base64,ZmFrZQ==" }))).rejects.toThrow("PNG is invalid");
  });
});

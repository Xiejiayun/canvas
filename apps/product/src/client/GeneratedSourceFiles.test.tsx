import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { deterministicZip } from "../../../../packages/product-runtime/src/deterministic-zip";
import { downloadGeneratedSourceFile, downloadGeneratedSourceFiles, GeneratedSourceFiles } from "./GeneratedSourceFiles";
import { sourceFilesZip } from "./html-source-export";

describe("generated source file delivery", () => {
  it("downloads source text without rendering or executing its contents", async () => {
    vi.useFakeTimers();
    const file = { path: "src/page.html", content: '<script>throw new Error("never execute")</script>' };
    const link = { href: "", download: "", click: vi.fn(), remove: vi.fn() };
    const createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:source-file");
    const revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    vi.stubGlobal("document", { createElement: () => link, body: { append: vi.fn() } });
    try {
      downloadGeneratedSourceFile(file);
      expect(link.download).toBe("page.html");
      expect(link.click).toHaveBeenCalledOnce();
      expect(link.remove).toHaveBeenCalledOnce();
      const blob = createUrl.mock.calls[0]![0] as Blob;
      expect(blob.type).toBe("text/plain;charset=utf-8");
      expect(await blob.text()).toBe(file.content);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(revokeUrl).toHaveBeenCalledWith("blob:source-file");
    } finally { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); }
  });

  it("downloads all generated resources in one ZIP with original paths and UTF-8 bytes", async () => {
    vi.useFakeTimers();
    const files = [
      { path: "index.html", content: '<script src="app.js"></script>\r\n' },
      { path: "app.js", content: 'document.title = "拾好";\n' },
      { path: "assets/包.svg", content: '<svg xmlns="http://www.w3.org/2000/svg"><title>购物袋</title></svg>' },
      { path: "canvas-assets/LICENSE.txt", content: "License\r\n" },
      { path: "notes/empty.txt", content: "" },
    ];
    const link = { href: "", download: "", click: vi.fn(), remove: vi.fn() };
    const append = vi.fn();
    const createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:source-archive");
    const revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    vi.stubGlobal("document", { createElement: () => link, body: { append } });
    try {
      downloadGeneratedSourceFiles(files, "拾好 / 日常好物商城");
      expect(link.download).toBe("拾好-日常好物商城-source.zip");
      expect(link.href).toBe("blob:source-archive");
      expect(append).toHaveBeenCalledWith(link);
      expect(link.click).toHaveBeenCalledOnce();
      expect(link.remove).toHaveBeenCalledOnce();
      expect(createUrl).toHaveBeenCalledOnce();
      const blob = createUrl.mock.calls[0]![0] as Blob;
      expect(blob.type).toBe("application/zip");
      expect(Buffer.from(await blob.arrayBuffer())).toEqual(deterministicZip(files.map(file => ({ path: file.path, bytes: Buffer.from(file.content) }))).bytes);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(revokeUrl).toHaveBeenCalledWith("blob:source-archive");
    } finally { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); }
  });

  it("offers one ZIP download and a collapsed file list without rendering source content", () => {
    const files = [{ path: "src/page.html", content: '<script>throw new Error("never execute")</script>' }, { path: "assets/style.css", content: "body{}" }];
    const markup = renderToStaticMarkup(<GeneratedSourceFiles files={files} title="Shop" />);
    expect(markup.match(/<button\b/gu)).toHaveLength(1);
    expect(markup).toContain("Download ZIP");
    expect(markup).toContain("<details>");
    expect(markup).toContain("View 2 files");
    expect(markup).toContain("src/page.html");
    expect(markup).toContain("assets/style.css");
    expect(markup).not.toContain("<script>");
  });

  it("hides the download card when there are no generated files", () => {
    expect(renderToStaticMarkup(<GeneratedSourceFiles />)).toBe("");
    expect(renderToStaticMarkup(<GeneratedSourceFiles files={[]} />)).toBe("");
  });

  it("keeps canonical App files when additional files reuse a path", () => {
    const canonical = { path: "app.js", content: "current App source" };
    const files = [canonical, { path: "APP.js", content: "stale sidecar" }];
    expect(Buffer.from(sourceFilesZip(files))).toEqual(deterministicZip([{ path: canonical.path, bytes: Buffer.from(canonical.content) }]).bytes);
    const markup = renderToStaticMarkup(<GeneratedSourceFiles files={files} />);
    expect(markup).toContain("View 1 file");
    expect(markup).not.toContain("APP.js");
  });

  it("packs a full HTML source tree plus sidecars beyond the sidecar-only limits", () => {
    const files = Array.from({ length: 96 }, (_, index) => ({ path: `${index < 64 ? "app" : "notes"}/${index}.txt`, content: "a".repeat(10_240) }));
    const expected = deterministicZip(files.map(file => ({ path: file.path, bytes: Buffer.from(file.content) }))).bytes;
    expect(Buffer.from(sourceFilesZip(files)).equals(expected)).toBe(true);
  });
});

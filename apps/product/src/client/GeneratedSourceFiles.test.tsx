import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { downloadGeneratedSourceFile, GeneratedSourceFiles } from "./GeneratedSourceFiles";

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
      const markup = renderToStaticMarkup(<GeneratedSourceFiles files={[file]} />);
      expect(markup).toContain("src/page.html");
      expect(markup).toContain('aria-label="Download src/page.html"');
      expect(markup).not.toContain("<script>");
    } finally { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); }
  });
});

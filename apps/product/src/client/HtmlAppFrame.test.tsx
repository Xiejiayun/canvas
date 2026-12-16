import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { HtmlPrototypeDocument } from "@societas/prototype-artifacts";
import { HtmlAppFrame } from "./HtmlAppFrame";
import { htmlAppFrameState } from "./html-app-frame-state";

const document: HtmlPrototypeDocument = {
  schemaVersion: 1, kind: "html", prototypeId: "status-app", name: "Status App", preset: "web", entrypoint: "index.html", defaultViewport: { width: 1280, height: 800 }, createdAt: "2026-09-14", updatedAt: "2026-09-14",
  files: [{ path: "index.html", content: '<!doctype html><html><body><h1>Original source</h1></body></html>' }],
};

describe("HTML App frame state", () => {
  it("binds status updates to the exact iframe window and the active render channel", () => {
    const frame = {} as Window, other = {} as Window;
    const data = { type: "canvas-html-frame-state", channel: "current", status: "error", message: "The page interaction failed" };
    expect(htmlAppFrameState({ source: frame, data }, frame, "current")).toEqual({ status: "error", message: data.message });
    expect(htmlAppFrameState({ source: other, data }, frame, "current")).toBeUndefined();
    expect(htmlAppFrameState({ source: frame, data }, frame, "reloaded-channel")).toBeUndefined();
    expect(htmlAppFrameState({ source: frame, data }, null, "current")).toBeUndefined();
    expect(htmlAppFrameState({ source: frame, data: { ...data, type: "canvas-html-runtime-error" } }, frame, "current")).toBeUndefined();
    for (const status of ["loading", "ready"] as const) expect(htmlAppFrameState({ source: frame, data: { ...data, status } }, frame, "current")).toEqual({ status });
  });

  it("rejects malformed state messages and bounds error copy from generated code", () => {
    const frame = {} as Window;
    for (const data of [null, "ready", { type: "canvas-html-frame-state", channel: "current", status: "error", message: 4 }, { type: "canvas-html-frame-state", channel: "current", status: "error", message: " " }]) expect(htmlAppFrameState({ source: frame, data }, frame, "current")).toBeUndefined();
    expect(htmlAppFrameState({ source: frame, data: { type: "canvas-html-frame-state", channel: "current", status: "error", message: "x".repeat(2000) } }, frame, "current")).toEqual({ status: "error", message: "x".repeat(1000) });
  });

  it("starts with an accessible loading state and a reload action without changing canonical source", () => {
    const before = structuredClone(document);
    const markup = renderToStaticMarkup(<HtmlAppFrame document={document} title="Status App preview" />);
    expect(markup).toContain('data-app-state="loading"');
    expect(markup).toContain('aria-busy="true"');
    expect(markup).toContain('role="status"');
    expect(markup).toContain("Reload App");
    expect(markup).toContain('sandbox="allow-scripts allow-forms"');
    expect(markup).not.toContain("allow-same-origin");
    expect(document).toEqual(before);
  });

  it("shows source preparation failures instead of rendering a blank iframe", () => {
    const markup = renderToStaticMarkup(<HtmlAppFrame document={{ ...document, files: [{ path: "index.html", content: '<img src="missing.svg">' }] }} title="Invalid App" />);
    expect(markup).toContain('data-app-state="error"');
    expect(markup).toContain('role="alert"');
    expect(markup).toContain("missing local file");
    expect(markup).not.toContain("<iframe");
  });

  it("registers editable frames with HtmlAppEditingProvider", () => {
    const markup = renderToStaticMarkup(
      <HtmlAppFrame document={document} title="Editable App" editPrototypeId="status-app" />,
    );
    expect(markup).toContain("canvas-html-content-state");
    expect(markup).toContain('data-app-state="loading"');
  });
});

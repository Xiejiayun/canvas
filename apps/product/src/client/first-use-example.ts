import type { HtmlPrototypeDocument } from "@societas/prototype-artifacts";
import source from "./first-use-running.html?raw";

/** An authored example, never a generated or saved account artifact. */
export const firstUseExample: HtmlPrototypeDocument = {
  schemaVersion: 1, kind: "html", prototypeId: "canvas-running-example", name: "小步 · 跑步原型示例",
  preset: "mobile", purpose: "prototype", defaultViewport: { width: 390, height: 800 }, entrypoint: "index.html",
  createdAt: "2026-11-05T00:00:00.000Z", updatedAt: "2026-11-05T00:00:00.000Z",
  files: [{ path: "index.html", content: source }],
};

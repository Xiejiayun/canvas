import { describe, expect, it } from "vitest";
import { Readable } from "node:stream";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

import { prototypeIntent, readDevelopmentJson } from "../vite.config";
import { GENERATION_REQUEST_BODY_LIMIT } from "./generation-request-limits";
import { version as canvasVersion } from "../../../package.json";
import { HomePage } from "./client/HomePage";
import { createInitialWorkspaceState } from "./client/workspace-state";

it("builds the homepage version meta from the same root version displayed by the brand", async () => {
  const directory = await mkdtemp(join(tmpdir(), "canvas-version-build-"));
  try {
    await writeFile(join(directory, "index.html"), "<!doctype html><html><head><title>Canvas</title></head><body></body></html>");
    const result = await build({ root: directory, configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)), logLevel: "silent", build: { write: false } });
    const output = Array.isArray(result) ? result.flatMap((bundle) => bundle.output) : "output" in result ? result.output : [];
    const homepage = output.find((asset) => asset.type === "asset" && asset.fileName === "index.html");
    expect(homepage?.type).toBe("asset");
    const html = homepage?.type === "asset" ? String(homepage.source) : "";
    expect(html).toContain(`<meta name="canvas-version" content="${canvasVersion}">`);
    expect(html.match(/name="canvas-version"/gu)).toHaveLength(1);
    const brand = renderToStaticMarkup(createElement(HomePage, { state: createInitialWorkspaceState(), dispatch: () => {}, onCreate: () => {}, onOpenSession: () => {} }));
    expect(brand).toContain(`<span class="brand-version">v${canvasVersion}</span>`);
  } finally {
    expect(dirname(resolve(directory))).toBe(resolve(tmpdir()));
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);

describe("development prototype generation input", () => {
  it("accepts complete editable artifact context without a character budget", () => {
    const value = `Update the theme\n\nCurrent editable artifact data:\n${"x".repeat(100_000)}`;

    expect(prototypeIntent(value)).toBe(value);
  });

  it("still rejects missing or blank intent", () => {
    expect(() => prototypeIntent(undefined)).toThrow(/non-empty string/u);
    expect(() => prototypeIntent("   ")).toThrow(/non-empty string/u);
  });

  it("reads generation JSON above the former image-only limit while retaining a bounded transport", async () => {
    const body = { context: "x".repeat(9 * 1024 * 1024) };
    const json = JSON.stringify(body);
    expect(await readDevelopmentJson(Readable.from([json.slice(0, 1_000_000), json.slice(1_000_000)]), GENERATION_REQUEST_BODY_LIMIT)).toEqual(body);
    await expect(readDevelopmentJson(Readable.from([json]), 8.5 * 1024 * 1024)).rejects.toThrow("too large");
    await expect(readDevelopmentJson(Readable.from(['{"context":"', "x".repeat(GENERATION_REQUEST_BODY_LIMIT), '"}']), GENERATION_REQUEST_BODY_LIMIT)).rejects.toThrow("too large");
  });
});

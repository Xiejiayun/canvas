import { describe, expect, it, vi } from "vitest";
import { createServer as createHttpServer } from "node:http";
import { Readable } from "node:stream";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build, createServer } from "vite";

import { prototypeIntent, readDevelopmentJson } from "../vite.config";
import { GENERATION_REQUEST_BODY_LIMIT } from "./generation-request-limits";
import { version as canvasVersion } from "../../../package.json";
import { HomePage } from "./client/HomePage";
import { createInitialWorkspaceState } from "./client/workspace-state";
import { htmlAppResponse } from "../../../packages/product-runtime/test/fixtures/html-app.js";
import { htmlDesignBriefFixture, isHtmlDesignRequest } from "../../../packages/product-runtime/test/fixtures/html-design.js";

it("builds the homepage version meta from the same root version displayed in the footer", async () => {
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
    const homeMarkup = renderToStaticMarkup(createElement(HomePage, { state: createInitialWorkspaceState(), dispatch: () => {}, onCreate: () => {}, onOpenSession: () => {} }));
    const footer = homeMarkup.match(/<footer\b[^>]*>(.*?)<\/footer>/su)?.[1];
    expect(footer).toContain(`<span>Canvas v${canvasVersion}</span>`);
  } finally {
    expect(dirname(resolve(directory))).toBe(resolve(tmpdir()));
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);

describe("development prototype generation input", () => {
  it("creates an editable draft through the development route when no review runner is configured", async () => {
    vi.stubEnv("BROWSER_RUNNER_URL", undefined);
    vi.stubEnv("BROWSER_RUNNER_TOKEN_FILE", undefined);
    let calls = 0;
    const model = createHttpServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      calls++;
      const content = isHtmlDesignRequest(JSON.parse(Buffer.concat(chunks).toString("utf8"))) ? htmlDesignBriefFixture() : htmlAppResponse();
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ output: [{ content: [{ type: "output_text", text: JSON.stringify(content) }] }] }));
    });
    await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
    const modelAddress = model.address();
    if (modelAddress === null || typeof modelAddress === "string") throw new Error("Expected a model test port.");
    let server: Awaited<ReturnType<typeof createServer>> | undefined;
    try {
      server = await createServer({ configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)), logLevel: "silent", server: { host: "127.0.0.1", port: 0, watch: null } });
      await server.listen();
      const address = server.httpServer?.address();
      if (address === null || address === undefined || typeof address === "string") throw new Error("Expected a development test port.");
      const response = await fetch(`http://127.0.0.1:${address.port}/api/dev/prototype-generation`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
        connection: { protocol: "openai-responses", baseUrl: `http://127.0.0.1:${modelAddress.port}/v1`, model: "test", timeoutMs: 30_000 },
        intent: "Build an interactive booking prototype", prototypeId: "development-review", artifactKind: "web", purpose: "prototype",
      }) });
      const result = await response.json();
      expect(response.status, JSON.stringify(result)).toBe(200);
      expect(result.document.purpose).toBe("prototype");
      expect(result.progress.warnings).toEqual([expect.objectContaining({ code: "generation_visual_review_unavailable" })]);
      expect(result.progress.steps.find((step: { id: string }) => step.id === "review").status).toBe("skipped");
      expect(calls).toBe(2);
    } finally {
      await server?.close();
      await new Promise<void>((resolve, reject) => model.close(error => error ? reject(error) : resolve()));
      vi.unstubAllEnvs();
    }
  }, 30_000);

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

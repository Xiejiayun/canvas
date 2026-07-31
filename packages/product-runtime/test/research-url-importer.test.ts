import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ResearchUrlImportError,
  SafeHttpResearchUrlImporter,
  extractWebPageText,
  isPublicResearchAddress,
  type PinnedHttpResponse,
} from "../src/research-url-importer.js";

const htmlResponse = (body: string, overrides: Partial<PinnedHttpResponse> = {}): PinnedHttpResponse => ({
  statusCode: 200,
  headers: { "content-type": "text/html; charset=utf-8" },
  bytes: new TextEncoder().encode(body),
  ...overrides,
});

test("safe URL import pins public DNS per redirect and extracts searchable HTML", async () => {
  const requested: string[] = [];
  const importer = new SafeHttpResearchUrlImporter({
    resolve: async (hostname) => [{ address: hostname === "docs.example.com" ? "93.184.216.34" : "8.8.8.8", family: 4 }],
    request: async (url, address) => {
      requested.push(`${url.toString()}@${address.address}`);
      return url.hostname === "docs.example.com"
        ? { statusCode: 302, headers: { location: "https://www.example.com/guide" }, bytes: new Uint8Array() }
        : htmlResponse("<html><head><title> Guide &amp; Evidence </title><script>secret()</script></head><body><h1>Launch</h1><p>Durable&nbsp;recovery</p></body></html>");
    },
  });
  const result = await importer.importWebPage("https://docs.example.com/start#fragment");
  assert.deepEqual(requested, [
    "https://docs.example.com/start@93.184.216.34",
    "https://www.example.com/guide@8.8.8.8",
  ]);
  assert.equal(result.requestedUrl, "https://docs.example.com/start");
  assert.equal(result.resolvedUrl, "https://www.example.com/guide");
  assert.equal(result.title, "Guide & Evidence");
  assert.match(result.searchText, /Launch\nDurable recovery/u);
  assert.doesNotMatch(result.searchText, /secret/u);
});

test("safe URL import rejects literal, DNS, redirect, port, and downgrade SSRF paths", async () => {
  let requests = 0;
  const importer = new SafeHttpResearchUrlImporter({
    resolve: async (hostname) => [{ address: hostname === "public.example" ? "8.8.8.8" : "127.0.0.1", family: 4 }],
    request: async () => { requests += 1; return { statusCode: 302, headers: { location: "http://private.example/" }, bytes: new Uint8Array() }; },
  });
  await assert.rejects(importer.importWebPage("http://127.0.0.1/"), (error: unknown) => error instanceof ResearchUrlImportError && error.code === "forbidden_address");
  await assert.rejects(importer.importWebPage("http://[::1]/"), (error: unknown) => error instanceof ResearchUrlImportError && error.code === "forbidden_address");
  await assert.rejects(importer.importWebPage("https://private.example/"), (error: unknown) => error instanceof ResearchUrlImportError && error.code === "forbidden_address");
  await assert.rejects(importer.importWebPage("https://public.example:8443/"), (error: unknown) => error instanceof ResearchUrlImportError && error.code === "forbidden_address");
  await assert.rejects(importer.importWebPage("https://public.example/"), (error: unknown) => error instanceof ResearchUrlImportError && error.code === "forbidden_address");
  assert.equal(requests, 1);
});

test("safe URL import rejects non-HTML, oversized, and non-UTF-8 responses", async () => {
  const response = { current: htmlResponse("ok") };
  const importer = new SafeHttpResearchUrlImporter({
    maxBytes: 4,
    resolve: async () => [{ address: "8.8.8.8", family: 4 }],
    request: async () => response.current,
  });
  response.current = htmlResponse("text", { headers: { "content-type": "text/plain" } });
  await assert.rejects(importer.importWebPage("https://example.com/"), (error: unknown) => error instanceof ResearchUrlImportError && error.code === "unsupported_content");
  response.current = htmlResponse("12345");
  await assert.rejects(importer.importWebPage("https://example.com/"), (error: unknown) => error instanceof ResearchUrlImportError && error.code === "response_too_large");
  response.current = { statusCode: 200, headers: { "content-type": "text/html" }, bytes: new Uint8Array([0xff]) };
  await assert.rejects(importer.importWebPage("https://example.com/"), (error: unknown) => error instanceof ResearchUrlImportError && error.code === "unsupported_content");
});

test("address and extraction helpers close reserved ranges and hidden markup", () => {
  assert.equal(isPublicResearchAddress("8.8.8.8"), true);
  assert.equal(isPublicResearchAddress("10.0.0.1"), false);
  assert.equal(isPublicResearchAddress("::1"), false);
  assert.equal(isPublicResearchAddress("64:ff9b::a00:1"), false);
  assert.equal(isPublicResearchAddress("2002:0a00:0001::"), false);
  assert.equal(isPublicResearchAddress("2606:4700:4700::1111"), true);
  assert.deepEqual(extractWebPageText("<title>A&#32;B</title><body><style>x</style><p>C&lt;D</p></body>", "fallback"), { title: "A B", text: "A B\nC<D" });
});

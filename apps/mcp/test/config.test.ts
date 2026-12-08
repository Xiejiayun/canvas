import assert from "node:assert/strict";
import test from "node:test";

import { parseMcpRuntimeConfig } from "../src/config.js";

test("parses bounded development configuration with loopback host protection", () => {
  const config = parseMcpRuntimeConfig({
    CANVAS_BASE_URL: "http://127.0.0.1:3000/",
    MCP_ALLOWED_ORIGINS: "https://agent.example",
  });
  assert.equal(config.canvasBaseUrl, "http://127.0.0.1:3000");
  assert.equal(config.port, 3100);
  assert.ok(config.allowedHosts.has("127.0.0.1"));
  assert.ok(config.allowedHosts.has("localhost"));
  assert.ok(config.allowedHosts.has("[::1]"));
  assert.ok(config.allowedOrigins.has("https://agent.example"));

  const ipv6Config = parseMcpRuntimeConfig({
    CANVAS_BASE_URL: "http://[::1]:3000/",
    MCP_ALLOWED_ORIGINS: "http://[::1]:5173",
  });
  assert.equal(ipv6Config.canvasBaseUrl, "http://[::1]:3000");
  assert.ok(ipv6Config.allowedOrigins.has("http://[::1]:5173"));
});

test("requires production HTTPS and an explicit public host allowlist", () => {
  assert.throws(() => parseMcpRuntimeConfig({ NODE_ENV: "production", CANVAS_BASE_URL: "https://canvas.example" }), /MCP_ALLOWED_HOSTS/u);
  assert.throws(() => parseMcpRuntimeConfig({ NODE_ENV: "production", CANVAS_BASE_URL: "http://127.0.0.1:3000", MCP_ALLOWED_HOSTS: "mcp.example" }), /HTTPS/u);
  assert.throws(() => parseMcpRuntimeConfig({ NODE_ENV: "production", CANVAS_BASE_URL: "https://canvas.example", MCP_ALLOWED_HOSTS: "mcp.example", MCP_ALLOWED_ORIGINS: "http://agent.example" }), /origins/u);
  const config = parseMcpRuntimeConfig({
    NODE_ENV: "production",
    CANVAS_BASE_URL: "https://canvas.example",
    MCP_ALLOWED_HOSTS: "mcp.example",
  });
  assert.deepEqual([...config.allowedHosts], ["mcp.example"]);
});

test("rejects invalid origin, host, port, and size settings", () => {
  assert.throws(() => parseMcpRuntimeConfig({ CANVAS_BASE_URL: "http://127.0.0.1:3000", MCP_ALLOWED_ORIGINS: "https://agent.example/path" }), /origins/u);
  assert.throws(() => parseMcpRuntimeConfig({ CANVAS_BASE_URL: "http://127.0.0.1:3000", MCP_ALLOWED_HOSTS: "bad host" }), /hostnames/u);
  assert.throws(() => parseMcpRuntimeConfig({ CANVAS_BASE_URL: "http://127.0.0.1:3000", PORT: "0" }), /PORT/u);
  assert.throws(() => parseMcpRuntimeConfig({ CANVAS_BASE_URL: "http://127.0.0.1:3000", MCP_MAX_EXPORT_BYTES: "999999999" }), /MCP_MAX_EXPORT_BYTES/u);
});

import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

import { parseVerifierArgs, verifyAzureDeployment } from "../verify_azure_deployment.mjs";

async function listen(routes) {
  const server = createServer((request, response) => {
    const route = routes(request.url ?? "/");
    response.statusCode = route.statusCode ?? 200;
    response.setHeader("content-type", "application/json; charset=utf-8");
    response.end(JSON.stringify(route.body));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error))),
  };
}

function productRoute(path) {
  if (path === "/health") return { body: { status: "ok" } };
  if (path === "/ready") return { body: { status: "ready" } };
  if (path === "/api/auth/config") {
    return { body: { googleEnabled: true, developmentAuth: false, accessRestricted: true } };
  }
  return { statusCode: 404, body: { error: "not_found" } };
}

function mcpRoute(path) {
  if (path === "/health") return { body: { status: "ok" } };
  if (path === "/ready") return { body: { status: "ready" } };
  return { statusCode: 404, body: { error: "not_found" } };
}

test("parses the two service URLs and bounded retry settings", () => {
  assert.deepEqual(parseVerifierArgs([
    "--product-url", "https://product.example/",
    "--mcp-url", "https://mcp.example",
    "--timeout-ms", "9000",
    "--interval-ms", "50",
    "--request-timeout-ms", "500",
  ]), {
    productUrl: "https://product.example",
    mcpUrl: "https://mcp.example",
    timeoutMs: 9000,
    intervalMs: 50,
    requestTimeoutMs: 500,
  });
  assert.throws(
    () => parseVerifierArgs(["--product-url", "https://product.example/path", "--mcp-url", "https://mcp.example"]),
    /origin URL/u,
  );
  assert.throws(
    () => parseVerifierArgs(["--product-url", "http://product.example", "--mcp-url", "https://mcp.example"]),
    /HTTPS or loopback HTTP/u,
  );
  assert.throws(() => parseVerifierArgs(["--product-url", "https://product.example"]), /--mcp-url/u);
});

test("accepts healthy Product, Google auth, and MCP contracts", async (context) => {
  const product = await listen(productRoute);
  const mcp = await listen(mcpRoute);
  context.after(async () => Promise.all([product.close(), mcp.close()]));

  const logs = [];
  await verifyAzureDeployment({
    productUrl: product.url,
    mcpUrl: mcp.url,
    timeoutMs: 500,
    intervalMs: 10,
    requestTimeoutMs: 200,
  }, { log: (message) => logs.push(message) });
  assert.match(logs.at(-1), /passed on attempt 1/u);
});

test("retries while a revision is starting", async (context) => {
  let readyAttempts = 0;
  const product = await listen((path) => {
    if (path === "/ready" && readyAttempts++ === 0) return { statusCode: 503, body: { status: "not_ready" } };
    return productRoute(path);
  });
  const mcp = await listen(mcpRoute);
  context.after(async () => Promise.all([product.close(), mcp.close()]));

  await verifyAzureDeployment({
    productUrl: product.url,
    mcpUrl: mcp.url,
    timeoutMs: 500,
    intervalMs: 5,
    requestTimeoutMs: 200,
  }, { log() {} });
  assert.equal(readyAttempts, 2);
});

test("fails closed when production Google auth is not restricted", async (context) => {
  const product = await listen((path) => path === "/api/auth/config"
    ? { body: { googleEnabled: true, developmentAuth: false, accessRestricted: false } }
    : productRoute(path));
  const mcp = await listen(mcpRoute);
  context.after(async () => Promise.all([product.close(), mcp.close()]));

  await assert.rejects(
    verifyAzureDeployment({
      productUrl: product.url,
      mcpUrl: mcp.url,
      timeoutMs: 25,
      intervalMs: 5,
      requestTimeoutMs: 100,
    }, { log() {} }),
    /Google auth config.*restricted access/u,
  );
});

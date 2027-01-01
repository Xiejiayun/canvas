import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

import { parseVerifierArgs, verifyAzureDeployment } from "../verify_azure_deployment.mjs";

// Use the same cold-start allowance for all real loopback requests.
const LOOPBACK_REQUEST_TIMEOUT_MS = 2_000;

function retryClock() {
  let time = 0;
  return {
    now: () => time,
    sleep: async (milliseconds) => { time += milliseconds; },
  };
}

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
    return { body: { googleEnabled: true, developmentAuth: false, accessRestricted: false } };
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
    googleAccessRestricted: false,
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
  const urls = ["--product-url", "https://product.example", "--mcp-url", "https://mcp.example"];
  assert.equal(parseVerifierArgs([...urls, "--google-access-restricted", "true"]).googleAccessRestricted, true);
  assert.throws(() => parseVerifierArgs([...urls, "--google-access-restricted", "False"]), /must be true or false/u);
});

test("accepts healthy Product, Google auth, and MCP contracts", async (context) => {
  const product = await listen(productRoute);
  const mcp = await listen(mcpRoute);
  context.after(async () => Promise.all([product.close(), mcp.close()]));

  const logs = [];
  await verifyAzureDeployment({
    productUrl: product.url,
    mcpUrl: mcp.url,
    timeoutMs: 5_000,
    intervalMs: 10,
    requestTimeoutMs: LOOPBACK_REQUEST_TIMEOUT_MS,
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
    timeoutMs: 5_000,
    intervalMs: 5,
    requestTimeoutMs: LOOPBACK_REQUEST_TIMEOUT_MS,
  }, { log() {} });
  assert.equal(readyAttempts, 2);
});

for (const googleAccessRestricted of [false, true]) {
  test(`accepts the configured Google access policy ${googleAccessRestricted} and rejects policy drift`, async (context) => {
    let accessRestricted = googleAccessRestricted;
    const product = await listen((path) => path === "/api/auth/config"
      ? { body: { googleEnabled: true, developmentAuth: false, accessRestricted } }
      : productRoute(path));
    const mcp = await listen(mcpRoute);
    context.after(async () => Promise.all([product.close(), mcp.close()]));
    const options = {
      productUrl: product.url, mcpUrl: mcp.url, googleAccessRestricted,
      timeoutMs: 30, intervalMs: 5, requestTimeoutMs: LOOPBACK_REQUEST_TIMEOUT_MS,
    };
    // Only retry sleeps advance the policy test's deadline. HTTP still runs over real sockets.
    const dependencies = { ...retryClock(), log() {} };
    await verifyAzureDeployment(options, dependencies);
    assert.equal(dependencies.now(), 0);
    accessRestricted = !googleAccessRestricted;
    await assert.rejects(verifyAzureDeployment(options, dependencies), /Google auth config.*accessRestricted=/u);
    assert.equal(dependencies.now(), options.timeoutMs);
  });
}

test("aborts all five pending requests at the configured request deadline", async (context) => {
  context.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const signals = [];
  const verification = verifyAzureDeployment({
    productUrl: "https://product.example", mcpUrl: "https://mcp.example",
    timeoutMs: 30, intervalMs: 5, requestTimeoutMs: 100,
  }, {
    log() {},
    fetchImpl: (_url, { signal }) => new Promise((_, reject) => {
      signals.push(signal);
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }),
  });
  assert.equal(signals.length, 5);
  context.mock.timers.tick(99);
  assert.ok(signals.every(signal => !signal.aborted));
  context.mock.timers.tick(1);
  assert.ok(signals.every(signal => signal.aborted));
  await assert.rejects(verification, (error) => {
    assert.match(error.message, /failed after 1 attempt/u);
    assert.equal(error.message.match(/timed out after 100ms/gu)?.length, 5);
    return true;
  });
});

test("rejects disabled Google login, development auth, and malformed access policy in public mode", async () => {
  for (const overrides of [{ googleEnabled: false }, { developmentAuth: true }, { accessRestricted: undefined }, { accessRestricted: "false" }]) {
    await assert.rejects(verifyAzureDeployment({
      productUrl: "https://product.example", mcpUrl: "https://mcp.example", timeoutMs: 1,
    }, {
      log() {},
      fetchImpl: async (url) => Response.json(url.endsWith("/api/auth/config")
        ? { googleEnabled: true, developmentAuth: false, accessRestricted: false, ...overrides }
        : { status: url.endsWith("/health") ? "ok" : "ready" }),
    }), /Google auth config/u);
  }
  await assert.rejects(verifyAzureDeployment({ productUrl: "https://product.example", mcpUrl: "https://mcp.example", googleAccessRestricted: "false" }), /must be a boolean/u);
});

test("appends the 404 routing hint only when both Product /health and /ready return HTTP 404", async () => {
  const clock = retryClock();
  const hint = "(hint: both /health and /ready returned HTTP 404; check custom domain binding, DNS/ingress routing, and active revision traffic weights)";
  await assert.rejects(
    verifyAzureDeployment({
      productUrl: "https://product.example",
      mcpUrl: "https://mcp.example",
      timeoutMs: 1,
      requestTimeoutMs: 100,
    }, {
      ...clock,
      log() {},
      fetchImpl: async (url) => url.startsWith("https://product.example")
        ? Response.json({ error: "not_found" }, { status: 404 })
        : Response.json({ status: url.endsWith("/health") ? "ok" : "ready" }),
    }),
    (error) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /^Azure deployment smoke checks failed after 1 attempt\(s\): /u);
      assert.ok(error.message.includes(hint));
      return true;
    },
  );

  // When only one Product endpoint returns 404, or only MCP returns 404, omit the Product 404 routing hint.
  await assert.rejects(
    verifyAzureDeployment({
      productUrl: "https://product.example",
      mcpUrl: "https://mcp.example",
      timeoutMs: 1,
      requestTimeoutMs: 100,
    }, {
      ...clock,
      log() {},
      fetchImpl: async (url) => {
        if (url === "https://product.example/health") return Response.json({ error: "not_found" }, { status: 404 });
        if (url === "https://product.example/ready") return Response.json({ status: "ready" });
        if (url === "https://product.example/api/auth/config") {
          return Response.json({ googleEnabled: true, developmentAuth: false, accessRestricted: false });
        }
        return Response.json({ error: "not_found" }, { status: 404 });
      },
    }),
    (error) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /^Azure deployment smoke checks failed after 1 attempt\(s\): /u);
      assert.ok(!error.message.includes(hint));
      return true;
    },
  );
});

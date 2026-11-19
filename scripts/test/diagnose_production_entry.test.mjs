import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEACTIVATED_REVISION_RECOMMENDED_CHECKS,
  diagnoseProductionEntry,
  matchAzureContainerAppStoppedSignature,
  parseEntryDiagnosisArgs,
  UNROUTED_404_RECOMMENDED_CHECKS,
} from "../diagnose_production_entry.mjs";

const REPO_ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const CLI_PATH = resolve(REPO_ROOT, "scripts/diagnose_production_entry.mjs");

async function listen(handler) {
  const server = createServer(handler);
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolveClose, reject) => {
      server.close((error) => (error === undefined ? resolveClose() : reject(error)));
    }),
  };
}

function healthyHandler({
  version = "1.4.1",
  accessRestricted = false,
  overrides = {},
  requests = [],
} = {}) {
  return (request, response) => {
    const path = (request.url ?? "/").split("?", 1)[0];
    requests.push({ method: request.method, path });
    if (path in overrides) {
      overrides[path](request, response);
      return;
    }
    if (path === "/") {
      response.statusCode = 200;
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.end(`<!doctype html><html><head><meta name="canvas-version" content="${version}"></head><body></body></html>`);
      return;
    }
    if (path === "/health") {
      response.statusCode = 200;
      response.setHeader("content-type", "application/json; charset=utf-8");
      response.end(JSON.stringify({ status: "ok" }));
      return;
    }
    if (path === "/ready") {
      response.statusCode = 200;
      response.setHeader("content-type", "application/json; charset=utf-8");
      response.end(JSON.stringify({ status: "ready" }));
      return;
    }
    if (path === "/api/auth/config") {
      response.statusCode = 200;
      response.setHeader("content-type", "application/json; charset=utf-8");
      response.end(JSON.stringify({ googleEnabled: true, developmentAuth: false, accessRestricted }));
      return;
    }
    if (path === "/api/account/github-copilot") {
      response.statusCode = 401;
      response.setHeader("content-type", "application/json; charset=utf-8");
      response.end(JSON.stringify({ error: { code: "authentication_required" } }));
      return;
    }
    if (path === "/api/auth/github-copilot/callback") {
      response.statusCode = 302;
      response.setHeader("location", "/?copilotError=session_expired");
      response.end();
      return;
    }
    response.statusCode = 404;
    response.setHeader("content-type", "application/json; charset=utf-8");
    response.end(JSON.stringify({ error: "not_found" }));
  };
}

function createTempDir(context, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  context.after(() => {
    const rel = relative(tmpdir(), dir);
    assert.ok(!isAbsolute(rel) && rel.startsWith(prefix) && !rel.includes(".."));
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test("parseEntryDiagnosisArgs parses valid options and rejects invalid inputs", () => {
  assert.deepEqual(parseEntryDiagnosisArgs(["--product-url", "https://canvas.example/"]), {
    productUrl: "https://canvas.example",
    expectedVersion: undefined,
    googleAccessRestricted: undefined,
    requestTimeoutMs: 15_000,
    output: undefined,
  });

  for (const loopback of ["http://127.0.0.1:3000", "http://localhost:3000/", "http://[::1]:3000"]) {
    assert.ok(parseEntryDiagnosisArgs(["--product-url", loopback]).productUrl.startsWith("http://"));
  }

  const full = parseEntryDiagnosisArgs([
    "--product-url", "https://canvas.example",
    "--expected-version", "1.4.1",
    "--google-access-restricted", "true",
    "--request-timeout-ms", "4500",
    "--output", "output/entry-diag-test/report.json",
  ], { repoRoot: REPO_ROOT, cwd: REPO_ROOT });
  assert.equal(full.productUrl, "https://canvas.example");
  assert.equal(full.expectedVersion, "1.4.1");
  assert.equal(full.googleAccessRestricted, true);
  assert.equal(full.requestTimeoutMs, 4500);
  assert.equal(full.output, resolve(REPO_ROOT, "output/entry-diag-test/report.json"));

  assert.throws(() => parseEntryDiagnosisArgs([]), /--product-url/u);
  assert.throws(() => parseEntryDiagnosisArgs(["--unknown", "1"]), /Unsupported argument/u);
  assert.throws(() => parseEntryDiagnosisArgs(["--product-url"]), /Missing value/u);
  assert.throws(
    () => parseEntryDiagnosisArgs(["--product-url", "https://canvas.example", "--product-url", "https://canvas.example"]),
    /Duplicate argument/u,
  );
  assert.throws(() => parseEntryDiagnosisArgs(["--product-url", "http://canvas.example"]), /HTTPS or loopback HTTP/u);
  assert.throws(() => parseEntryDiagnosisArgs(["--product-url", "https://canvas.example/path"]), /origin URL/u);
  assert.throws(() => parseEntryDiagnosisArgs(["--product-url", "https://user:pass@canvas.example"]), /origin URL/u);
  assert.throws(() => parseEntryDiagnosisArgs(["--product-url", "https://canvas.example?a=1"]), /origin URL/u);
  assert.throws(() => parseEntryDiagnosisArgs(["--product-url", "https://canvas.example", "--expected-version", "v1.4.1"]), /semver/u);
  assert.throws(() => parseEntryDiagnosisArgs(["--product-url", "https://canvas.example", "--expected-version", "01.4.1"]), /semver/u);
  assert.throws(() => parseEntryDiagnosisArgs(["--product-url", "https://canvas.example", "--google-access-restricted", "True"]), /true or false/u);
  assert.throws(() => parseEntryDiagnosisArgs(["--product-url", "https://canvas.example", "--request-timeout-ms", "0"]), /positive integer/u);
});

test("parseEntryDiagnosisArgs enforces Git-ignored directories for --output inside a repository", (context) => {
  const outsideDir = createTempDir(context, "canvas-entry-outside-");
  const outsideFile = join(outsideDir, "diagnosis.json");
  assert.equal(
    parseEntryDiagnosisArgs(["--product-url", "https://canvas.example", "--output", outsideFile], {
      repoRoot: REPO_ROOT,
      cwd: REPO_ROOT,
    }).output,
    outsideFile,
  );

  for (const rejected of [
    "README.md",
    "new-untracked.json",
    ".env",
    "docs/report.json",
    "scripts/report.json",
    "docs/secret.pem",
    ".git/report.json",
    "output/",
    "output",
  ]) {
    assert.throws(
      () => parseEntryDiagnosisArgs(["--product-url", "https://canvas.example", "--output", rejected], {
        repoRoot: REPO_ROOT,
        cwd: REPO_ROOT,
      }),
      /--output/u,
      `Expected ${rejected} to be rejected`,
    );
  }

  const repo = createTempDir(context, "canvas-entry-repo-");
  const git = (...args) => {
    const res = spawnSync("git", args, { cwd: repo, encoding: "utf8", windowsHide: true });
    assert.equal(res.status, 0, res.stderr);
  };
  git("init", "--initial-branch=main");
  git("config", "user.name", "Entry Diag Fixture");
  git("config", "user.email", "entry-diag@example.invalid");
  git("config", "core.autocrlf", "false");
  writeFileSync(join(repo, ".gitignore"), "/ignored-dir/\n*.log\n");
  mkdirSync(join(repo, "tracked-dir"));
  writeFileSync(join(repo, "tracked-dir/file.txt"), "tracked\n");
  git("add", ".");
  git("commit", "-m", "fixture");

  assert.equal(
    parseEntryDiagnosisArgs(["--product-url", "https://canvas.example", "--output", "ignored-dir/report.json"], {
      repoRoot: repo,
      cwd: repo,
    }).output,
    resolve(repo, "ignored-dir/report.json"),
  );
  assert.throws(
    () => parseEntryDiagnosisArgs(["--product-url", "https://canvas.example", "--output", "tracked-dir/app.log"], {
      repoRoot: repo,
      cwd: repo,
    }),
    /Git-ignored directory/u,
  );
});

test("diagnoseProductionEntry classifies a healthy deployment with read-only GET requests and manual redirects", async (context) => {
  const requests = [];
  let accessRestricted = false;
  const server = await listen(healthyHandler({
    version: "1.4.1",
    requests,
    overrides: {
      "/api/auth/config": (_req, res) => {
        res.statusCode = 200;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ googleEnabled: true, developmentAuth: false, accessRestricted }));
      },
    },
  }));
  context.after(() => server.close());

  const fixedNow = 1_789_000_000_000;
  const report = await diagnoseProductionEntry(
    { productUrl: server.url, expectedVersion: "1.4.1", googleAccessRestricted: false },
    { now: () => fixedNow },
  );

  assert.equal(report.status, "healthy");
  assert.equal(report.classification, "healthy");
  assert.equal(report.productionWrites, false);
  assert.equal(report.productUrl, server.url);
  assert.equal(report.checkedAt, new Date(fixedNow).toISOString());
  assert.equal(report.observedVersion, "1.4.1");
  assert.deepEqual(report.recommendedChecks, []);
  assert.equal(report.remediation, null);
  assert.deepEqual(
    Object.keys(report.routes),
    ["/", "/health", "/ready", "/api/auth/config", "/api/account/github-copilot", "/api/auth/github-copilot/callback"],
  );
  for (const route of Object.values(report.routes)) {
    assert.equal(route.ok, true);
    assert.equal(route.error, null);
    assert.equal(route.latencyMs, 0);
  }
  assert.equal(report.routes["/api/auth/github-copilot/callback"].status, 302);
  assert.equal(report.routes["/api/auth/github-copilot/callback"].details.location, "/?copilotError=session_expired");
  assert.ok(requests.every((entry) => entry.method === "GET"));
  assert.equal(requests.filter((entry) => entry.path === "/").length, 1);

  // Without --google-access-restricted, both true and false accessRestricted are valid.
  accessRestricted = true;
  const unrestrictedOmitted = await diagnoseProductionEntry({ productUrl: server.url });
  assert.equal(unrestrictedOmitted.classification, "healthy");
  assert.equal(unrestrictedOmitted.routes["/api/auth/config"].details.accessRestricted, true);
});

test("diagnoseProductionEntry classifies ingress_or_domain_unrouted_404 when /, /health, and /ready all return 404", async (context) => {
  const server = await listen((_request, response) => {
    response.statusCode = 404;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ error: "not_found" }));
  });
  context.after(() => server.close());

  const report = await diagnoseProductionEntry({ productUrl: server.url, expectedVersion: "1.4.1" });
  assert.equal(report.status, "unhealthy");
  assert.equal(report.classification, "ingress_or_domain_unrouted_404");
  assert.equal(report.productionWrites, false);
  assert.equal(report.observedVersion, null);
  assert.equal(report.routes["/"].status, 404);
  assert.equal(report.routes["/health"].status, 404);
  assert.equal(report.routes["/ready"].status, 404);
  assert.deepEqual(report.recommendedChecks, [
    "dns-resolution-and-cname",
    "containerapp-custom-domain-and-certificate",
    "containerapp-ingress-and-traffic-weights",
    "active-revision-and-replica-logs",
  ]);
  assert.deepEqual(report.recommendedChecks, UNROUTED_404_RECOMMENDED_CHECKS);
  assert.equal(report.routes["/"].details.azureContainerAppStopped, undefined);
  assert.equal(report.routes["/health"].details.azureContainerAppStopped, undefined);
  assert.match(report.remediation, /DNS\/CNAME/u);

  // Generic HTML 404 (including oversized body > 16 KiB) remains ingress_or_domain_unrouted_404.
  const genericHtmlServer = await listen((_request, response) => {
    response.statusCode = 404;
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(`<!doctype html><html><head><title>404 Not Found</title></head><body>${"x".repeat(32 * 1024)}</body></html>`);
  });
  context.after(() => genericHtmlServer.close());

  const genericHtmlReport = await diagnoseProductionEntry({ productUrl: genericHtmlServer.url });
  assert.equal(genericHtmlReport.status, "unhealthy");
  assert.equal(genericHtmlReport.classification, "ingress_or_domain_unrouted_404");
  assert.equal(genericHtmlReport.routes["/"].status, 404);
  assert.equal(genericHtmlReport.routes["/health"].status, 404);
  assert.equal(genericHtmlReport.routes["/ready"].status, 404);
  assert.equal(genericHtmlReport.routes["/"].details.azureContainerAppStopped, undefined);
});

const AZURE_CONTAINER_APP_STOPPED_HTML = `<!DOCTYPE html>
<html>
<head>
    <title>Azure Container App - Unavailable</title>
</head>
<body>
<div id="feature">
    <div id="content">
        <h1 id="unavailable">Error 404 - This Container App is stopped or does not exist.</h1>
        <p id="tryAgain">The Container App you have attempted to reach is currently stopped or does not exist.</p>
        <p id="toAdmin">If you are the Container App administrator, please visit <a href="https://portal.azure.com/">Azure Portal</a>.</p>
    </div>
</div>
</body>
</html>`;

test("matchAzureContainerAppStoppedSignature detects ACA stopped/deactivated signatures without false positives", () => {
  assert.deepEqual(
    matchAzureContainerAppStoppedSignature({ body: AZURE_CONTAINER_APP_STOPPED_HTML }),
    { detected: true, signal: "azure-container-app-unavailable-title" },
  );
  assert.deepEqual(
    matchAzureContainerAppStoppedSignature({ body: "Error 404 - This Container App is stopped or does not exist." }),
    { detected: true, signal: "container-app-stopped-message" },
  );
  assert.deepEqual(
    matchAzureContainerAppStoppedSignature({ body: "The Container App is currently deactivated." }),
    { detected: true, signal: "container-app-currently-stopped-message" },
  );
  assert.deepEqual(
    matchAzureContainerAppStoppedSignature({ body: "Container App revision canvas--001 is deactivated." }),
    { detected: true, signal: "container-app-revision-deactivated-message" },
  );
  assert.deepEqual(
    matchAzureContainerAppStoppedSignature({ headers: new Headers({ "x-ms-containerapp-status": "Stopped" }) }),
    { detected: true, signal: "header:x-ms-containerapp-status" },
  );
  assert.deepEqual(
    matchAzureContainerAppStoppedSignature({ headers: { "x-ms-containerapp-revision-status": "deactivated" } }),
    { detected: true, signal: "header:x-ms-containerapp-revision-status" },
  );

  for (const nonMatch of [
    {},
    { body: "" },
    { body: JSON.stringify({ error: "not_found" }) },
    { body: "<html><head><title>404 Not Found</title></head><body>nginx</body></html>" },
    { headers: new Headers({ "x-ms-containerapp-status": "Running" }), body: "Not Found" },
  ]) {
    assert.deepEqual(matchAzureContainerAppStoppedSignature(nonMatch), { detected: false, signal: null });
  }
});

test("diagnoseProductionEntry classifies container_app_revision_deactivated when ACA returns a stopped/deactivated 404", async (context) => {
  const stoppedHtmlServer = await listen((_request, response) => {
    response.statusCode = 404;
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(AZURE_CONTAINER_APP_STOPPED_HTML);
  });
  context.after(() => stoppedHtmlServer.close());

  const htmlReport = await diagnoseProductionEntry({ productUrl: stoppedHtmlServer.url, expectedVersion: "1.4.1" });
  assert.equal(htmlReport.status, "unhealthy");
  assert.equal(htmlReport.classification, "container_app_revision_deactivated");
  assert.equal(htmlReport.productionWrites, false);
  assert.equal(htmlReport.observedVersion, null);
  assert.deepEqual(htmlReport.recommendedChecks, DEACTIVATED_REVISION_RECOMMENDED_CHECKS);
  assert.match(htmlReport.remediation, /az containerapp revision list/u);
  assert.match(htmlReport.remediation, /az containerapp revision activate/u);
  for (const routePath of ["/", "/health", "/ready", "/api/auth/config", "/api/account/github-copilot", "/api/auth/github-copilot/callback"]) {
    assert.equal(htmlReport.routes[routePath].status, 404);
    assert.equal(htmlReport.routes[routePath].details.azureContainerAppStopped, true);
    assert.equal(htmlReport.routes[routePath].details.azureContainerAppSignal, "azure-container-app-unavailable-title");
  }

  const stoppedHeaderServer = await listen((_request, response) => {
    response.statusCode = 404;
    response.setHeader("content-type", "application/json");
    response.setHeader("x-ms-containerapp-revision-status", "deactivated");
    response.end(JSON.stringify({ error: "not_found" }));
  });
  context.after(() => stoppedHeaderServer.close());

  const headerReport = await diagnoseProductionEntry({ productUrl: stoppedHeaderServer.url });
  assert.equal(headerReport.status, "unhealthy");
  assert.equal(headerReport.classification, "container_app_revision_deactivated");
  assert.deepEqual(headerReport.recommendedChecks, DEACTIVATED_REVISION_RECOMMENDED_CHECKS);
  assert.equal(headerReport.routes["/"].details.azureContainerAppSignal, "header:x-ms-containerapp-revision-status");
  assert.equal(headerReport.routes["/health"].details.azureContainerAppSignal, "header:x-ms-containerapp-revision-status");
});

test("diagnoseProductionEntry classifies revision_unavailable_5xx on 5xx, timeout, or network failure", async (context) => {
  const unavailableServer = await listen(healthyHandler({
    overrides: {
      "/ready": (_req, res) => {
        res.statusCode = 503;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ status: "not_ready" }));
      },
    },
  }));
  context.after(() => unavailableServer.close());

  const report503 = await diagnoseProductionEntry({ productUrl: unavailableServer.url });
  assert.equal(report503.status, "unhealthy");
  assert.equal(report503.classification, "revision_unavailable_5xx");
  assert.equal(report503.routes["/ready"].status, 503);
  assert.equal(report503.routes["/ready"].details.bodyStatus, "not_ready");

  const slowServer = await listen(healthyHandler({
    overrides: {
      "/health": (_req, res) => {
        setTimeout(() => {
          if (!res.writableEnded) {
            res.statusCode = 200;
            res.end(JSON.stringify({ status: "ok" }));
          }
        }, 250).unref();
      },
    },
  }));
  context.after(() => slowServer.close());

  const reportTimeout = await diagnoseProductionEntry({ productUrl: slowServer.url, requestTimeoutMs: 40 });
  assert.equal(reportTimeout.classification, "revision_unavailable_5xx");
  assert.equal(reportTimeout.routes["/health"].status, null);
  assert.equal(reportTimeout.routes["/health"].details.timedOut, true);

  const reportNetworkError = await diagnoseProductionEntry(
    { productUrl: "https://canvas.example" },
    {
      fetchImpl: async () => {
        throw new TypeError("fetch failed");
      },
    },
  );
  assert.equal(reportNetworkError.classification, "revision_unavailable_5xx");
  assert.equal(reportNetworkError.routes["/health"].status, null);
  assert.equal(reportNetworkError.routes["/health"].details.networkError, true);
});

test("diagnoseProductionEntry classifies version_or_policy_drift when core routes are 200 but version or auth policy drifts", async (context) => {
  let homepageHtml = '<html><head><meta name="canvas-version" content="1.4.0"></head></html>';
  let authConfig = { googleEnabled: true, developmentAuth: false, accessRestricted: false };
  const server = await listen(healthyHandler({
    overrides: {
      "/": (_req, res) => {
        res.statusCode = 200;
        res.setHeader("content-type", "text/html");
        res.end(homepageHtml);
      },
      "/api/auth/config": (_req, res) => {
        res.statusCode = 200;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(authConfig));
      },
    },
  }));
  context.after(() => server.close());

  const versionDrift = await diagnoseProductionEntry({ productUrl: server.url, expectedVersion: "1.4.1" });
  assert.equal(versionDrift.status, "unhealthy");
  assert.equal(versionDrift.classification, "version_or_policy_drift");
  assert.equal(versionDrift.observedVersion, "1.4.0");
  assert.equal(versionDrift.routes["/"].ok, false);

  homepageHtml = "<html><head><title>Canvas</title></head></html>";
  const missingMeta = await diagnoseProductionEntry({ productUrl: server.url });
  assert.equal(missingMeta.classification, "version_or_policy_drift");
  assert.equal(missingMeta.observedVersion, null);

  homepageHtml = '<html><head><meta content="1.4.1" name="canvas-version" /></head></html>';
  authConfig = { googleEnabled: true, developmentAuth: false, accessRestricted: true };
  const policyDrift = await diagnoseProductionEntry({
    productUrl: server.url,
    expectedVersion: "1.4.1",
    googleAccessRestricted: false,
  });
  assert.equal(policyDrift.classification, "version_or_policy_drift");
  assert.equal(policyDrift.routes["/api/auth/config"].ok, false);

  authConfig = { googleEnabled: false, developmentAuth: true, accessRestricted: false };
  const flagDrift = await diagnoseProductionEntry({ productUrl: server.url, expectedVersion: "1.4.1" });
  assert.equal(flagDrift.classification, "version_or_policy_drift");
});

test("diagnoseProductionEntry classifies partial_route_failure when some routes succeed and others fail unexpectedly", async (context) => {
  const copilotMissing = await listen(healthyHandler({
    overrides: {
      "/api/account/github-copilot": (_req, res) => {
        res.statusCode = 404;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ error: "not_found" }));
      },
    },
  }));
  context.after(() => copilotMissing.close());

  const missingCopilotReport = await diagnoseProductionEntry({ productUrl: copilotMissing.url });
  assert.equal(missingCopilotReport.status, "unhealthy");
  assert.equal(missingCopilotReport.classification, "partial_route_failure");
  assert.equal(missingCopilotReport.routes["/api/account/github-copilot"].ok, false);

  const badCallback = await listen(healthyHandler({
    overrides: {
      "/api/auth/github-copilot/callback": (_req, res) => {
        res.statusCode = 302;
        res.setHeader("location", "/?copilotError=not_configured");
        res.end();
      },
    },
  }));
  context.after(() => badCallback.close());

  const badCallbackReport = await diagnoseProductionEntry({ productUrl: badCallback.url });
  assert.equal(badCallbackReport.classification, "partial_route_failure");

  const onlyHomepage404 = await listen(healthyHandler({
    overrides: {
      "/": (_req, res) => {
        res.statusCode = 404;
        res.end("Not found");
      },
    },
  }));
  context.after(() => onlyHomepage404.close());

  const onlyHomepageReport = await diagnoseProductionEntry({ productUrl: onlyHomepage404.url });
  assert.equal(onlyHomepageReport.classification, "partial_route_failure");
});

function runCli(args) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      cwd: REPO_ROOT,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.on("error", rejectRun);
    child.on("close", (status) => {
      resolveRun({
        status,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      });
    });
  });
}

test("CLI writes JSON output, exits 0 when healthy, and exits non-zero when unhealthy", async (context) => {
  const outDir = createTempDir(context, "canvas-entry-cli-");
  const healthyServer = await listen(healthyHandler({ version: "1.4.1" }));
  context.after(() => healthyServer.close());

  const healthyOutput = join(outDir, "healthy.json");
  const okRun = await runCli([
    "--product-url", healthyServer.url,
    "--expected-version", "1.4.1",
    "--google-access-restricted", "false",
    "--output", healthyOutput,
  ]);
  assert.equal(okRun.status, 0, okRun.stderr);
  const okReport = JSON.parse(okRun.stdout);
  assert.equal(okReport.classification, "healthy");
  assert.equal(okReport.productionWrites, false);
  assert.deepEqual(JSON.parse(readFileSync(healthyOutput, "utf8")), okReport);

  const unroutedServer = await listen((_req, res) => {
    res.statusCode = 404;
    res.end();
  });
  context.after(() => unroutedServer.close());

  const unroutedOutput = join(outDir, "unrouted.json");
  const failRun = await runCli([
    "--product-url", unroutedServer.url,
    "--output", unroutedOutput,
  ]);
  assert.equal(failRun.status, 1);
  const failReport = JSON.parse(failRun.stdout);
  assert.equal(failReport.classification, "ingress_or_domain_unrouted_404");
  assert.deepEqual(JSON.parse(readFileSync(unroutedOutput, "utf8")), failReport);

  const deactivatedServer = await listen((_req, res) => {
    res.statusCode = 404;
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(AZURE_CONTAINER_APP_STOPPED_HTML);
  });
  context.after(() => deactivatedServer.close());

  const deactivatedOutput = join(outDir, "deactivated.json");
  const deactivatedRun = await runCli([
    "--product-url", deactivatedServer.url,
    "--output", deactivatedOutput,
  ]);
  assert.equal(deactivatedRun.status, 1);
  const deactivatedReport = JSON.parse(deactivatedRun.stdout);
  assert.equal(deactivatedReport.classification, "container_app_revision_deactivated");
  assert.match(deactivatedReport.remediation, /az containerapp revision list/u);
  assert.deepEqual(JSON.parse(readFileSync(deactivatedOutput, "utf8")), deactivatedReport);

  const readmeBefore = readFileSync(join(REPO_ROOT, "README.md"), "utf8");
  const rejectedOutputRun = await runCli([
    "--product-url", healthyServer.url,
    "--output", "README.md",
  ]);
  assert.equal(rejectedOutputRun.status, 1);
  assert.match(rejectedOutputRun.stderr, /Git-ignored directory/u);
  assert.equal(readFileSync(join(REPO_ROOT, "README.md"), "utf8"), readmeBefore);
  assert.equal(existsSync(join(REPO_ROOT, "untracked-diag.json")), false);
});

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { CopilotPrototypeGenerationProvider } from "../packages/product-runtime/src/copilot-prototype-generation-provider.ts";

// Run with: pnpm exec tsx scripts/verify_copilot_workflow_live.mjs
// Uses the explicitly supplied CANVAS_COPILOT_TEST_TOKEN or the active gh account.
// Tokens remain in memory and are never included in saved evidence or logs.
const requireSdk = createRequire(new URL("../packages/product-runtime/package.json", import.meta.url));
const { CopilotClient } = await import(pathToFileURL(requireSdk.resolve("@github/copilot-sdk")).href);
const model = process.env.CANVAS_COPILOT_TEST_MODEL ?? "gpt-5.4-mini";
const outputDirectory = resolve(process.env.CANVAS_COPILOT_TEST_OUTPUT ?? "output/copilot-workflow-live");
const token = process.env.CANVAS_COPILOT_TEST_TOKEN?.trim()
  || execFileSync("gh", ["auth", "token", "--hostname", "github.com"], { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }).trim();
assert.ok(token.length > 0, "A GitHub Copilot credential is required.");

const cases = [
  { name: "prompt-plan", search: false, intent: "画一个中文系统架构图，展示浏览器通过 HTTPS 调用 API 服务，API 服务再通过 SQL 访问数据库。只使用此提示提供的信息，不需要联网。请分析需求，创建 TODO，然后逐项执行。" },
  { name: "native-search", search: true, intent: "请通过 GitHub Copilot 联网搜索 GitHub Copilot SDK 的官方文档，确认 SDK、Copilot CLI 运行时与模型服务之间的关系。先分析我的需求并建立具体 TODO，然后逐项执行，最后用中文画一个 3 到 5 个节点的简洁架构图，并保留真实搜索来源。必须执行真实 web search，不要只依赖已有知识。" },
];

function nativeSourceUrls(results) {
  const urls = new Set();
  for (const result of results) {
    if (result === null || typeof result !== "object") continue;
    const contents = Array.isArray(result.contents) ? result.contents : [];
    const envelopes = [result.content, result.detailedContent, ...contents.map((item) => item?.text)];
    for (const envelope of envelopes) {
      if (typeof envelope !== "string") continue;
      let payload;
      try { payload = JSON.parse(envelope); }
      catch { continue; }
      const annotations = payload?.text?.annotations;
      if (!Array.isArray(annotations)) continue;
      for (const annotation of annotations) {
        if (typeof annotation?.url_citation?.url !== "string") continue;
        try { urls.add(new URL(annotation.url_citation.url).href); }
        catch { /* Invalid annotation URLs cannot prove source attribution. */ }
      }
    }
  }
  return urls;
}

let stage = "initialization";
const report = { model, startedAt: new Date().toISOString(), cases: [] };
try {
  await mkdir(outputDirectory, { recursive: true });
  report.account = execFileSync("gh", ["api", "user", "--jq", ".login"], { encoding: "utf8", windowsHide: true, env: { ...process.env, GH_TOKEN: token }, stdio: ["ignore", "pipe", "ignore"] }).trim();
  if (process.env.CANVAS_COPILOT_TEST_LOGIN) assert.equal(report.account, process.env.CANVAS_COPILOT_TEST_LOGIN);
  for (const testCase of cases) {
    stage = testCase.name;
    const trace = [];
    const snapshots = [];
    const searches = new Map();
    let successfulSearches = 0;
    const createClient = (configuration) => {
      const client = new CopilotClient(configuration);
      const start = client.start.bind(client);
      client.start = async () => {
        await start();
        const auth = await client.getAuthStatus();
        assert.equal(auth.isAuthenticated, true, "Copilot authentication failed.");
        const status = await client.getStatus();
        report.runtimeVersion = status.version;
      };
      const createSession = client.createSession.bind(client);
      client.createSession = (sessionConfiguration) => createSession({
        ...sessionConfiguration,
        onEvent(event) {
          sessionConfiguration.onEvent?.(event);
          if (event.type === "tool.execution_start") {
            const { toolCallId, toolName, mcpServerName, mcpToolName } = event.data;
            trace.push({ event: "start", toolCallId, toolName, mcpServerName, mcpToolName });
            if (mcpServerName === "github-mcp-server" && mcpToolName === "web_search") searches.set(toolCallId, true);
          }
          if (event.type === "tool.execution_complete") {
            trace.push({ event: "complete", toolCallId: event.data.toolCallId, success: event.data.success });
            if (searches.has(event.data.toolCallId) && event.data.success) {
              successfulSearches += 1;
              trace.at(-1).searchResult = event.data.result;
            }
          }
        },
      });
      return client;
    };
    const provider = new CopilotPrototypeGenerationProvider({
      tokenProvider: async () => token,
      model,
      timeoutMs: 300_000,
      createClient,
    });
    const startedAt = Date.now();
    let result;
    try {
      result = await provider.generate({
        kind: "architecture",
        prototypeId: `copilot-live-${testCase.name}`,
        intent: testCase.intent,
        now: new Date().toISOString(),
        onProgress(progress) {
          snapshots.push(structuredClone(progress));
          const active = progress.steps.find((step) => step.status === "active");
          const previous = snapshots.at(-2)?.steps.find((step) => step.status === "active");
          if (active?.id !== previous?.id) console.log(JSON.stringify({ case: testCase.name, activeTask: active?.label ?? null }));
        },
      });
    } catch (error) {
      await writeFile(resolve(outputDirectory, `${testCase.name}.json`), `${JSON.stringify({ name: testCase.name, successfulSearches, trace, snapshots, failed: true }, null, 2)}\n`, "utf8");
      throw error;
    }
    assert.equal(result.providerId, "github-copilot");
    assert.ok(result.document.nodeOrder.length >= 3, "The generated editable graph must contain at least three nodes.");
    assert.ok(result.document.edgeOrder.length >= 2, "The graph must connect the requested components.");
    assert.ok(result.progress.steps.length >= 2, "The request must produce a real TODO plan.");
    assert.ok(result.progress.steps.every((step) => step.status === "complete"), "Every TODO must complete.");
    for (const progress of snapshots) {
      assert.ok(progress.steps.filter((step) => step.status === "active").length <= 1, "TODOs must execute one at a time.");
      const active = progress.steps.findIndex((step) => step.status === "active");
      if (active >= 0) assert.ok(progress.steps.slice(0, active).every((step) => step.status === "complete"), "Earlier TODOs must finish before the next starts.");
    }
    if (testCase.search) {
      assert.ok(successfulSearches >= 1, "Native GitHub Copilot web_search must execute successfully.");
      assert.ok(result.progress.sources.length >= 1, "Successful search must expose source links.");
      assert.ok(result.progress.sources.every((source) => source.url.startsWith("https://")));
      assert.ok(result.progress.sources.every((source) => !/[【】]/u.test(decodeURIComponent(source.url))), "Source URLs must not contain appended citation markers.");
      const citationUrls = nativeSourceUrls(trace.map((event) => event.searchResult));
      assert.ok(citationUrls.size > 0, "The native search must return indexed URL citations.");
      assert.ok(result.progress.sources.every((source) => citationUrls.has(source.url)), "Source links must come from native search citation metadata.");
    } else assert.equal(successfulSearches, 0, "The supplied-information task should not search the web.");
    const evidence = { name: testCase.name, durationMs: Date.now() - startedAt, successfulSearches, trace, snapshots, result };
    await writeFile(resolve(outputDirectory, `${testCase.name}.json`), `${JSON.stringify(evidence, null, 2)}\n`, "utf8");
    report.cases.push({ name: testCase.name, durationMs: evidence.durationMs, todoLabels: result.progress.steps.map((step) => step.label), successfulSearches, sources: result.progress.sources, nodes: result.document.nodeOrder.length, edges: result.document.edgeOrder.length, passed: true });
  }
  report.completedAt = new Date().toISOString();
  await writeFile(resolve(outputDirectory, "summary.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(JSON.stringify(report));
} catch (error) {
  // Upstream SDK exceptions can contain provider output or credentials.
  const message = error instanceof assert.AssertionError ? error.message : "Live Copilot operation failed; no credential or upstream error was logged.";
  await mkdir(outputDirectory, { recursive: true });
  await writeFile(resolve(outputDirectory, "summary.json"), `${JSON.stringify({ ...report, failedStage: stage, message }, null, 2)}\n`, "utf8");
  console.error(`Copilot live workflow verification failed during ${stage}: ${message}`);
  process.exitCode = 1;
}
/* global URL, process, console, structuredClone */

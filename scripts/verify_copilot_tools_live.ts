import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { CopilotClient } from "@github/copilot-sdk";
import { CopilotPrototypeGenerationProvider } from "../packages/product-runtime/src/copilot-prototype-generation-provider.js";
import { nativeToolName } from "../packages/product-runtime/src/copilot-tool-policy.js";
import type { PrototypeGenerationProgress } from "../packages/product-runtime/src/prototype-generation-provider.js";

async function main(): Promise<void> {
const output = resolve(process.env["CANVAS_COPILOT_TEST_OUTPUT"] ?? "output/copilot-tools-live");
const model = process.env["CANVAS_COPILOT_TEST_MODEL"] ?? "gpt-5.4-mini";
const token = process.env["CANVAS_COPILOT_TEST_TOKEN"]?.trim() || execFileSync("gh", ["auth", "token", "--hostname", "github.com"], { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }).trim();
const account = execFileSync("gh", ["api", "user", "--jq", ".login"], { encoding: "utf8", windowsHide: true, env: { ...process.env, GH_TOKEN: token }, stdio: ["ignore", "pipe", "ignore"] }).trim();
assert.ok(token);

const cases = [
  {
    name: "workspace-question-review",
    tools: ["ask_user", "skill", "view", "glob", "grep", "canvas_bash", "task", "validate_canvas_artifact", "submit_canvas_artifact_file"],
    prompt: "Create a simple English architecture diagram with exactly Browser, API, and one database connected by HTTPS and SQL. This is also an explicit Canvas tool workflow request: first use ask_user to ask me which database, with PostgreSQL and SQLite as choices, and use my answer in the diagram. Use the canvas-artifact skill. Use view to read request.json and artifact.schema.json, glob to find JSON context files, and grep to locate Browser in request.json. Use create to write artifact.json, then use edit to revise its diagram title to 'Verified tool workflow'. Put a short summary in deliverables/README.md. Run canvas_bash to use Node.js to parse artifact.json, verify it has exactly three nodes, and write deliverables/check.txt containing 'three nodes verified'. Then delegate a bounded review with task to canvas-reviewer and wait for it to finish. Call validate_canvas_artifact and finally submit_canvas_artifact_file. Do not skip these explicitly requested tools. Do not search online. Use a concise 4-6 task plan.",
  },
  {
    name: "native-research",
    tools: ["web_search", "web_fetch", "get_file_contents"],
    prompt: "Research the official GitHub Copilot SDK architecture. You must use all three actual research tools: web_search to discover official docs, web_fetch to read https://raw.githubusercontent.com/github/copilot-sdk/main/README.md, and the GitHub get_file_contents tool to read README.md from owner github, repository copilot-sdk. Summarize the relationship between an application, SDK, CLI runtime, and model service in a clear English architecture diagram with 4 nodes. Complete the research before artifact submission and retain real source links. Do not substitute remembered facts or only web search for the other two requested tools.",
  },
];

await mkdir(output, { recursive: true });
const report: Record<string, unknown> = { account, model, startedAt: new Date().toISOString(), cases: [] };
for (const testCase of cases.filter((item) => !process.env["CANVAS_COPILOT_TEST_CASE"] || item.name === process.env["CANVAS_COPILOT_TEST_CASE"])) {
  const calls = new Map<string, string>();
  const successful = new Set<string>();
  const events: Array<Record<string, unknown>> = [];
  const snapshots: PrototypeGenerationProgress[] = [];
  let answers = 0;
  const provider = new CopilotPrototypeGenerationProvider({ tokenProvider: async () => token, model, timeoutMs: 300_000,
    createClient: (configuration) => {
      const client = new CopilotClient(configuration);
      const create = client.createSession.bind(client);
      client.createSession = (sessionConfig) => create({ ...sessionConfig,
        tools: sessionConfig.tools?.map((tool) => ({ ...tool, handler: tool.handler === undefined ? undefined : async (args, invocation) => {
          const result = await tool.handler!(args, invocation);
          if (["plan_canvas_tasks", "complete_canvas_task", "submit_canvas_artifact", "submit_canvas_artifact_file"].includes(tool.name)) events.push({ type: "canvas.tool_result", name: tool.name, result });
          return result;
        } })),
        hooks: { ...sessionConfig.hooks, onPreToolUse: async (input, invocation) => {
          const decision = await sessionConfig.hooks?.onPreToolUse?.(input, invocation);
          if (decision?.permissionDecision === "deny") events.push({ type: "policy.denied", name: input.toolName, reason: decision.permissionDecisionReason });
          return decision;
        } }, onEvent(event) {
        sessionConfig.onEvent?.(event);
        if (event.type === "tool.execution_start") {
          const name = nativeToolName(event.data.mcpToolName ?? event.data.toolName);
          calls.set(event.data.toolCallId, name);
          events.push({ type: event.type, id: event.data.toolCallId, name, ...(name === "apply_patch" ? { arguments: event.data.arguments } : {}) });
          console.log(JSON.stringify({ case: testCase.name, tool: name }));
        }
        if (event.type === "tool.execution_complete") {
          const name = calls.get(event.data.toolCallId);
          if (name !== undefined && event.data.success) successful.add(name);
          events.push({ type: event.type, id: event.data.toolCallId, name, success: event.data.success });
        }
        if (event.type === "subagent.completed" || event.type === "subagent.failed") events.push({ type: event.type, agent: event.data.agentName });
      } });
      return client;
    },
  });
  try {
    const result = await provider.generate({ kind: "architecture", prototypeId: `tools-live-${testCase.name}`, intent: testCase.prompt, now: new Date().toISOString(),
      onProgress: (progress) => snapshots.push(progress),
      onInteraction: async (request) => {
        if (request.kind === "permission") return { kind: "permission", approved: false };
        const selected = request.choices?.find((choice) => choice.includes("SQLite"));
        assert.ok(selected, "The live question must offer the expected database choice.");
        answers += 1;
        return { kind: "answer", answer: selected, wasFreeform: false };
      },
    });
    for (const name of testCase.tools) assert.ok(successful.has(name), `The required tool ${name} did not succeed.`);
    if (testCase.name === "workspace-question-review") {
      assert.ok(successful.has("apply_patch") || (successful.has("create") && successful.has("edit")), "The model's native file writing tools must execute successfully.");
      assert.ok(answers > 0);
      assert.ok(JSON.stringify(result.document).includes("SQLite"));
      assert.ok(result.document.sourceFiles?.some((file) => file.path === "check.txt" && file.content.includes("three nodes verified")));
      assert.ok(events.some((event) => event["type"] === "subagent.completed" && event["agent"] === "canvas-reviewer"));
    } else assert.ok((result.progress?.sources.length ?? 0) >= 1);
    await writeFile(resolve(output, `${testCase.name}.json`), JSON.stringify({ passed: true, result, events, snapshots }, null, 2));
    (report["cases"] as unknown[]).push({ name: testCase.name, passed: true, successfulTools: [...successful], answers });
  } catch (error) {
    const message = error instanceof assert.AssertionError ? error.message : "Live tool workflow failed; upstream details were not logged.";
    await writeFile(resolve(output, `${testCase.name}.json`), JSON.stringify({ passed: false, message, successfulTools: [...successful], events, snapshots }, null, 2));
    (report["cases"] as unknown[]).push({ name: testCase.name, passed: false, successfulTools: [...successful], message });
    process.exitCode = 1;
  }
  await writeFile(resolve(output, "summary.json"), JSON.stringify({ ...report, updatedAt: new Date().toISOString() }, null, 2));
}
console.log(JSON.stringify(report));
}

void main().catch(() => { console.error("Live tool verification could not initialize; credentials and upstream details were not logged."); process.exitCode = 1; });

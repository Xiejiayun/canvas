import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import type { AgentTask } from "@societas/agent-contracts";
import type { BlobStorePort } from "@societas/blob-store-contracts";
import type {
  AgentNodeExecutionContext,
  AgentNodeExecutionResult,
} from "@societas/agent-runtime";
import type { ReviewerFindingSeverity } from "@societas/agent-lifecycle-contracts";
import type { PromptContextProjection } from "@societas/project-context";

export interface AerialAgentNodeOptions {
  baseUrl: string;
  apiKeyFile: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
  readApiKey?: (path: string) => Promise<string>;
}

export interface ProductAgentNodeExecutorOptions {
  task: AgentTask;
  blobStore: Pick<BlobStorePort, "put">;
  mode: "fake" | "aerial";
  now(): string;
  promptContext?: PromptContextProjection;
  aerial?: AerialAgentNodeOptions;
}

interface ProposedFinding {
  severity: ReviewerFindingSeverity;
  subjectNodeId: string;
  summary: string;
}

interface AgentNodeProposal {
  summary: string;
  findings: ProposedFinding[];
  resolvedFindingIds: string[];
  inputTokens: number;
  outputTokens: number;
  wallClockMs: number;
}

interface AerialResponse {
  output?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
  usage?: { input_tokens?: number; output_tokens?: number };
}

type Rec = Record<string, unknown>;

const NODE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    summary: { type: "string", minLength: 1, maxLength: 1_200 },
    findings: {
      type: "array",
      maxItems: 8,
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          severity: { type: "string", enum: ["blocker", "major", "minor", "info"] },
          subjectNodeId: { type: "string", minLength: 1 },
          summary: { type: "string", minLength: 1, maxLength: 600 },
        },
        required: ["severity", "subjectNodeId", "summary"],
      },
    },
    resolvedFindingIds: { type: "array", maxItems: 8, items: { type: "string", minLength: 1 } },
  },
  required: ["summary", "findings", "resolvedFindingIds"],
} as const;

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const record = value as Rec;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}

function hashBytes(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function record(value: unknown, label: string): Rec {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Rec;
}

function exact(value: Rec, fields: readonly string[], label: string): void {
  const allowed = new Set(fields);
  const unexpected = Object.keys(value).find((field) => !allowed.has(field));
  if (unexpected !== undefined) throw new Error(`${label}.${unexpected} is not allowed`);
}

function text(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maxLength) throw new Error(`${label} must be non-empty and at most ${maxLength} characters`);
  return value.trim();
}

function usage(value: unknown): number {
  return Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : 0;
}

function outputText(response: AerialResponse): string {
  for (const output of response.output ?? []) {
    for (const content of output.content ?? []) {
      if (content.type === "output_text" && typeof content.text === "string") return content.text;
    }
  }
  throw new Error("Aerial Agent node returned no output text");
}

function parseProposal(
  raw: unknown,
  context: AgentNodeExecutionContext,
  metrics: Pick<AgentNodeProposal, "inputTokens" | "outputTokens" | "wallClockMs">,
): AgentNodeProposal {
  const root = record(raw, "Agent node response");
  exact(root, ["summary", "findings", "resolvedFindingIds"], "Agent node response");
  if (!Array.isArray(root["findings"]) || root["findings"].length > 8) throw new Error("Agent node findings must be a bounded array");
  const findings = root["findings"].map((value, index): ProposedFinding => {
    const finding = record(value, `Agent node findings[${index}]`);
    exact(finding, ["severity", "subjectNodeId", "summary"], `Agent node findings[${index}]`);
    const severity = finding["severity"];
    if (severity !== "blocker" && severity !== "major" && severity !== "minor" && severity !== "info") throw new Error(`Agent node findings[${index}].severity is unsupported`);
    const subjectNodeId = text(finding["subjectNodeId"], `Agent node findings[${index}].subjectNodeId`, 200);
    if (context.node.role !== "reviewer" || !context.node.reviewSubjectNodeIds.includes(subjectNodeId)) {
      throw new Error(`Agent node findings[${index}] is outside reviewer authority`);
    }
    return { severity, subjectNodeId, summary: text(finding["summary"], `Agent node findings[${index}].summary`, 600) };
  });
  if (!Array.isArray(root["resolvedFindingIds"]) || root["resolvedFindingIds"].length > 8) throw new Error("Agent node resolvedFindingIds must be a bounded array");
  const resolvedFindingIds = root["resolvedFindingIds"].map((value, index) => text(value, `Agent node resolvedFindingIds[${index}]`, 240));
  if (new Set(resolvedFindingIds).size !== resolvedFindingIds.length) throw new Error("Agent node resolvedFindingIds must be unique");
  const openFindingIds = new Set(context.findings.filter((finding) => finding.status !== "resolved").map((finding) => finding.findingId));
  if (resolvedFindingIds.some((findingId) => !openFindingIds.has(findingId)) || (resolvedFindingIds.length > 0 && context.node.phase !== "repair")) {
    throw new Error("Agent node resolved findings are outside repair authority");
  }
  return {
    summary: text(root["summary"], "Agent node summary", 1_200),
    findings,
    resolvedFindingIds,
    ...metrics,
  };
}

function deterministicProposal(context: AgentNodeExecutionContext, task: AgentTask, promptContext?: PromptContextProjection): AgentNodeProposal {
  const goal = typeof task.structuredIntent["goal"] === "string" ? task.structuredIntent["goal"] : task.capability;
  const firstReview = context.node.nodeId === "review";
  const repair = context.node.phase === "repair";
  return {
    summary: `${context.persona.name}: ${context.node.objective} for ${goal}`,
    findings: firstReview ? [{ severity: "blocker", subjectNodeId: "operate", summary: "Run one bounded repair before candidate readiness" }] : [],
    resolvedFindingIds: repair
      ? context.findings.filter((finding) => finding.status !== "resolved" && (finding.severity === "blocker" || finding.severity === "major")).map((finding) => finding.findingId)
      : [],
    inputTokens: 64 + context.dependencyOutputRefs.length * 8 + (promptContext?.estimatedTokens ?? 0),
    outputTokens: 64,
    wallClockMs: 1,
  };
}

class AerialAgentNodeProvider {
  readonly #baseUrl: string;
  readonly #apiKeyFile: string;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;
  readonly #readApiKey: (path: string) => Promise<string>;

  constructor(options: AerialAgentNodeOptions) {
    this.#baseUrl = options.baseUrl.replace(/\/$/u, "");
    this.#apiKeyFile = options.apiKeyFile;
    this.#timeoutMs = options.timeoutMs;
    this.#fetch = options.fetchImpl ?? fetch;
    this.#readApiKey = options.readApiKey ?? ((path) => readFile(path, "utf8"));
  }

  async execute(context: AgentNodeExecutionContext, task: AgentTask, promptContext?: PromptContextProjection): Promise<AgentNodeProposal> {
    const startedAt = Date.now();
    const apiKey = (await this.#readApiKey(this.#apiKeyFile)).trim();
    if (apiKey.length === 0) throw new Error("Aerial API key file is empty");
    const response = await this.#fetch(`${this.#baseUrl}/responses`, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: context.route.selectedModelId,
        instructions: "Execute exactly one declared Agent work node. Do not expand scope. Reviewer nodes may report findings only for reviewSubjectNodeIds. Repair nodes may resolve only supplied open finding IDs. Return concise evidence-linked JSON.",
        input: JSON.stringify({
          task: { capability: task.capability, structuredIntent: task.structuredIntent },
          promptContext,
          persona: context.persona,
          node: context.node,
          dependencyOutputRefs: context.dependencyOutputRefs,
          openFindings: context.findings.filter((finding) => finding.status !== "resolved"),
        }),
        text: { format: { type: "json_schema", name: "canvas_agent_node", strict: true, schema: NODE_SCHEMA } },
        reasoning: { effort: context.node.role === "reviewer" || context.node.role === "strategist" ? "medium" : "low" },
        max_output_tokens: 1_500,
        store: false,
      }),
      signal: AbortSignal.timeout(this.#timeoutMs),
    });
    if (!response.ok) throw new Error(`Aerial Agent node failed with HTTP ${response.status}`);
    const decoded = await response.json() as AerialResponse;
    return parseProposal(JSON.parse(outputText(decoded)), context, {
      inputTokens: usage(decoded.usage?.input_tokens),
      outputTokens: usage(decoded.usage?.output_tokens),
      wallClockMs: Math.max(1, Date.now() - startedAt),
    });
  }
}

export class ProductAgentNodeExecutor {
  readonly #task: AgentTask;
  readonly #blobStore: Pick<BlobStorePort, "put">;
  readonly #mode: "fake" | "aerial";
  readonly #now: () => string;
  readonly #promptContext: PromptContextProjection | undefined;
  readonly #aerial?: AerialAgentNodeProvider;

  constructor(options: ProductAgentNodeExecutorOptions) {
    this.#task = structuredClone(options.task);
    this.#blobStore = options.blobStore;
    this.#mode = options.mode;
    this.#now = options.now;
    this.#promptContext = options.promptContext === undefined ? undefined : structuredClone(options.promptContext);
    if (options.mode === "aerial") {
      if (options.aerial === undefined) throw new Error("Aerial Agent node options are required in aerial mode");
      this.#aerial = new AerialAgentNodeProvider(options.aerial);
    }
  }

  async execute(context: AgentNodeExecutionContext): Promise<AgentNodeExecutionResult> {
    if (context.run.generationId !== this.#task.id) throw new Error("AgentRun generationId does not match its durable Agent task");
    const proposal = this.#mode === "aerial"
      ? await this.#aerial!.execute(context, this.#task, this.#promptContext)
      : deterministicProposal(context, this.#task, this.#promptContext);
    const createdAt = this.#now();
    const repairAttempt = context.run.phaseDag
      .filter((node) => node.phase === "repair")
      .filter((node) => context.intermediateArtifacts.some((artifact) => artifact.nodeId === node.nodeId))
      .length;
    const artifactRef = `agent-node-output:${context.run.runId}:${context.attemptId}`;
    const findings = proposal.findings.map((finding, index) => ({
      findingId: `${artifactRef}:finding:${index + 1}`,
      reviewerNodeId: context.node.nodeId,
      subjectNodeId: finding.subjectNodeId,
      severity: finding.severity,
      status: "open" as const,
      summary: finding.summary,
      evidenceRefs: [artifactRef],
      repairAttempt,
      createdAt,
    }));
    const payload = {
      schemaVersion: 1,
      runId: context.run.runId,
      nodeId: context.node.nodeId,
      attemptId: context.attemptId,
      personaId: context.persona.personaId,
      route: context.route,
      dependencyOutputRefs: context.dependencyOutputRefs,
      summary: proposal.summary,
      findings,
      resolvedFindingIds: proposal.resolvedFindingIds,
    };
    const bytes = new TextEncoder().encode(canonical(payload));
    const contentHash = hashBytes(bytes);
    await this.#blobStore.put({
      access: { actorId: this.#task.actorId, projectId: this.#task.projectId, capabilities: ["write"] },
      expectedHash: contentHash,
      class: "derived",
      scope: { class: "derived", revisionId: artifactRef, attemptId: context.attemptId, outputKind: "agent_node_output" },
      mediaType: "application/json",
      retention: { kind: "referenced" },
      bytes,
    });
    const downstream = context.run.phaseDag.filter((node) => node.dependsOn.includes(context.node.nodeId));
    return {
      usage: {
        inputTokens: proposal.inputTokens,
        outputTokens: proposal.outputTokens,
        costMicros: 0,
        wallClockMs: proposal.wallClockMs,
      },
      message: proposal.summary,
      outputRefs: [artifactRef],
      intermediateArtifacts: [{
        artifactRef,
        nodeId: context.node.nodeId,
        attemptId: context.attemptId,
        kind: "agent-node-output",
        contentHash,
        createdAt,
      }],
      handoffs: downstream.map((node) => ({
        handoffId: `agent-handoff:${context.run.runId}:${context.node.nodeId}:${node.nodeId}:${context.attemptId}`,
        fromNodeId: context.node.nodeId,
        toNodeId: node.nodeId,
        summary: proposal.summary,
        sourceRefs: [],
        artifactRefs: [artifactRef],
        createdAt,
      })),
      findings,
      resolvedFindingIds: proposal.resolvedFindingIds,
    };
  }
}

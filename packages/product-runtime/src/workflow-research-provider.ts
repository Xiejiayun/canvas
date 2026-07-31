import { readFile } from "node:fs/promises";

import type { WorkflowJsonValue } from "@societas/workflow-graph";

export interface WorkflowResearchInput {
  query: string;
  instructions: string;
  sourceRefs: string[];
  signal: AbortSignal;
  modelId?: string;
}

export interface WorkflowResearchProvider {
  readonly id: string;
  research(input: WorkflowResearchInput): Promise<WorkflowJsonValue>;
}

export const deterministicWorkflowResearchProvider: WorkflowResearchProvider = {
  id: "deterministic-demo",
  async research(input) {
    return {
      providerId: "deterministic-demo",
      mode: "simulated",
      summary: `Simulated research for: ${input.query}`,
      findings: [],
      sourceRefs: [...input.sourceRefs],
      ...(input.modelId === undefined ? {} : { modelId: input.modelId }),
    };
  },
};

interface AerialResearchProviderOptions {
  baseUrl: string;
  apiKeyFile: string;
  model: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
  readApiKey?: (path: string) => Promise<string>;
}

interface AerialResponse {
  output?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
}

function outputText(response: AerialResponse): string {
  for (const output of response.output ?? []) {
    for (const content of output.content ?? []) {
      if (content.type === "output_text" && typeof content.text === "string") return content.text;
    }
  }
  throw new Error("Aerial workflow research returned no output text");
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string, maximum: number): string {
  if (typeof value !== "string" || value.length === 0 || value.length > maximum) {
    throw new Error(`${label} must be a non-empty string of at most ${maximum} characters`);
  }
  return value;
}

const RESEARCH_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "findings"],
  properties: {
    summary: { type: "string", minLength: 1, maxLength: 4_000 },
    findings: {
      type: "array",
      maxItems: 8,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["claim", "evidence", "sourceRefs"],
        properties: {
          claim: { type: "string", minLength: 1, maxLength: 800 },
          evidence: { type: "string", minLength: 1, maxLength: 1_600 },
          sourceRefs: {
            type: "array",
            maxItems: 12,
            items: { type: "string", minLength: 1, maxLength: 512 },
          },
        },
      },
    },
  },
} as const;

export class AerialWorkflowResearchProvider implements WorkflowResearchProvider {
  readonly id = "aerial-local";
  readonly #baseUrl: string;
  readonly #apiKeyFile: string;
  readonly #model: string;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;
  readonly #readApiKey: (path: string) => Promise<string>;

  constructor(options: AerialResearchProviderOptions) {
    this.#baseUrl = options.baseUrl.replace(/\/$/u, "");
    this.#apiKeyFile = options.apiKeyFile;
    this.#model = options.model;
    this.#timeoutMs = options.timeoutMs;
    this.#fetch = options.fetchImpl ?? fetch;
    this.#readApiKey = options.readApiKey ?? ((path) => readFile(path, "utf8"));
  }

  async research(input: WorkflowResearchInput): Promise<WorkflowJsonValue> {
    const apiKey = (await this.#readApiKey(this.#apiKeyFile)).trim();
    if (apiKey.length === 0) throw new Error("Aerial API key file is empty");
    const response = await this.#fetch(`${this.#baseUrl}/responses`, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: input.modelId ?? this.#model,
        instructions: [
          "Research the supplied question using only evidence available to you and the supplied source references.",
          "Keep claims distinct from evidence. Never invent a source. State uncertainty explicitly.",
          input.instructions,
        ].filter((item) => item.length > 0).join("\n"),
        input: `Question: ${input.query}\nSource references: ${input.sourceRefs.join(", ") || "none"}`,
        text: {
          format: {
            type: "json_schema",
            name: "workflow_research_result",
            strict: true,
            schema: RESEARCH_SCHEMA,
          },
        },
        reasoning: { effort: "medium" },
        max_output_tokens: 3_000,
        store: false,
      }),
      signal: AbortSignal.any([input.signal, AbortSignal.timeout(this.#timeoutMs)]),
    });
    if (!response.ok) throw new Error(`Aerial workflow research failed with HTTP ${response.status}`);
    const payload = JSON.parse(outputText(await response.json() as AerialResponse)) as unknown;
    const root = record(payload, "workflow research");
    if (Reflect.ownKeys(root).some((key) => key !== "summary" && key !== "findings")) {
      throw new Error("workflow research contains an unknown field");
    }
    const summary = text(root["summary"], "workflow research summary", 4_000);
    if (!Array.isArray(root["findings"]) || root["findings"].length > 8) {
      throw new Error("workflow research findings must be a bounded array");
    }
    const findings = root["findings"].map((value, index) => {
      const finding = record(value, `workflow research findings[${index}]`);
      if (
        Reflect.ownKeys(finding).some(
          (key) => key !== "claim" && key !== "evidence" && key !== "sourceRefs",
        )
        || !Array.isArray(finding["sourceRefs"])
        || finding["sourceRefs"].length > 12
      ) throw new Error(`workflow research findings[${index}] is invalid`);
      return {
        claim: text(finding["claim"], `workflow research findings[${index}].claim`, 800),
        evidence: text(finding["evidence"], `workflow research findings[${index}].evidence`, 1_600),
        sourceRefs: finding["sourceRefs"].map(
          (source, sourceIndex) => text(
            source,
            `workflow research findings[${index}].sourceRefs[${sourceIndex}]`,
            512,
          ),
        ),
      };
    });
    return { providerId: this.id, mode: "live", summary, findings };
  }
}

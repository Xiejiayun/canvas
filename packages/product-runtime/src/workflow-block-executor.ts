import {
  WorkflowBlockExecutionError,
  type WorkflowBlockExecutionInput,
  type WorkflowBlockExecutor,
  type WorkflowContextValue,
  type WorkflowJsonValue,
  type WorkflowPortOutput,
} from "@societas/workflow-graph";

import type { WorkflowResearchProvider } from "./workflow-research-provider.js";

interface HandlerResponse {
  statusCode: number;
  body: unknown;
}

export interface ProductWorkflowBlockExecutorConfig {
  projectId: string;
}

export interface ProductWorkflowBlockExecutorDeps {
  workspaceHandler(raw: unknown): Promise<HandlerResponse>;
  researchProvider: WorkflowResearchProvider;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function inputValues(input: WorkflowBlockExecutionInput, portId: string): WorkflowContextValue[] {
  return input.inputs.find((port) => port.portId === portId)?.values ?? [];
}

function contextText(context: WorkflowContextValue): string {
  return typeof context.value === "string"
    ? context.value
    : JSON.stringify(context.value);
}

function artifactReference(context: WorkflowContextValue | undefined): {
  artifactId: string;
  revisionId: string;
} {
  const value = record(context?.value);
  if (
    context?.kind !== "artifact-revision"
    || typeof value?.["artifactId"] !== "string"
    || typeof value["revisionId"] !== "string"
  ) {
    throw new WorkflowBlockExecutionError(
      "invalid_artifact_context",
      "Workflow block requires a persisted artifact revision context.",
      false,
    );
  }
  return { artifactId: value["artifactId"], revisionId: value["revisionId"] };
}

function output(portId: string, kind: WorkflowContextValue["kind"], value: WorkflowJsonValue): WorkflowPortOutput[] {
  return [{ portId, context: { kind, value } }];
}

function providerFailure(code: string, message: string, retryable = true): never {
  throw new WorkflowBlockExecutionError(code, message, retryable);
}

export class ProductWorkflowBlockExecutor implements WorkflowBlockExecutor {
  readonly #config: ProductWorkflowBlockExecutorConfig;
  readonly #deps: ProductWorkflowBlockExecutorDeps;

  constructor(config: ProductWorkflowBlockExecutorConfig, deps: ProductWorkflowBlockExecutorDeps) {
    this.#config = config;
    this.#deps = deps;
  }

  async executeBlock(input: WorkflowBlockExecutionInput): Promise<WorkflowPortOutput[]> {
    const { block } = input;
    if (block.kind === "input") return output("value", "text", block.config.text);
    if (block.kind === "source") return output("sources", "source-set", [...block.config.sourceRefs]);
    if (block.kind === "prompt") {
      const context = inputValues(input, "context").map(contextText).filter((value) => value.length > 0);
      const prompt = [block.config.template, ...context].filter((value) => value.length > 0).join("\n\n");
      return output("prompt", "text", prompt);
    }
    if (block.kind === "research") {
      const query = contextText(inputValues(input, "query")[0]!);
      const sourceRefs = inputValues(input, "sources").flatMap((context) =>
        Array.isArray(context.value)
          ? context.value.filter((value): value is string => typeof value === "string")
          : []
      );
      try {
        const result = await this.#deps.researchProvider.research({
          query,
          instructions: block.config.instructions,
          sourceRefs,
          signal: input.signal,
          ...(input.modelRoute === undefined ? {} : { modelId: input.modelRoute.modelId }),
        });
        return output("research", "research-result", result);
      } catch (error) {
        providerFailure(
          "research_provider_failed",
          error instanceof Error ? error.message : "Research provider failed.",
        );
      }
    }
    if (block.kind === "prototype" || block.kind === "diagram") {
      const instructions = inputValues(input, "instructions").map(contextText).join("\n\n");
      const intent = [block.config.intent, instructions].filter((value) => value.length > 0).join("\n\n");
      const response = await this.#deps.workspaceHandler({
        method: "POST",
        path: `/api/projects/${encodeURIComponent(this.#config.projectId)}/generations`,
        body: {
          idempotencyKey: `workflow:${input.runId}:${block.blockId}`,
          intent,
          kind: block.kind === "prototype" ? "web" : "diagram",
          scope: "project",
          anchor: { x: block.position.x, y: block.position.y },
          ...(input.modelRoute === undefined ? {} : { modelId: input.modelRoute.modelId }),
        },
      });
      const body = record(response.body);
      const drafts = body?.["drafts"];
      const draft = Array.isArray(drafts) ? record(drafts[0]) : undefined;
      const artifact = record(draft?.["artifact"]);
      const revision = record(draft?.["revision"]);
      if (
        (response.statusCode !== 200 && response.statusCode !== 201)
        || typeof artifact?.["artifactId"] !== "string"
        || typeof revision?.["revisionId"] !== "string"
      ) {
        providerFailure(
          "artifact_generation_failed",
          `Artifact generation failed with status ${response.statusCode}.`,
        );
      }
      return output("artifact", "artifact-revision", {
        artifactId: artifact["artifactId"],
        revisionId: revision["revisionId"],
        generationId: typeof draft?.["generationId"] === "string" ? draft["generationId"] : "unknown",
      });
    }
    if (block.kind === "review") {
      const artifact = artifactReference(inputValues(input, "artifact")[0]);
      const response = await this.#deps.workspaceHandler({
        method: "GET",
        path: `/api/projects/${encodeURIComponent(this.#config.projectId)}/artifacts/${encodeURIComponent(artifact.artifactId)}/revisions/${encodeURIComponent(artifact.revisionId)}`,
      });
      if (response.statusCode !== 200) {
        providerFailure("artifact_review_failed", "Artifact revision could not be read for review.", false);
      }
      return output("review", "review-result", {
        passed: true,
        reviewer: "structural-review-v1",
        checks: ["artifact_revision_readable"],
        ...artifact,
      });
    }
    const artifact = artifactReference(inputValues(input, "artifact")[0]);
    const review = record(inputValues(input, "review")[0]?.value);
    if (review?.["passed"] === false) {
      providerFailure("review_rejected_export", "Artifact review did not pass.", false);
    }
    const suffix = block.config.format === "json" ? "" : `/export.${block.config.format}`;
    const url = `/api/projects/${encodeURIComponent(this.#config.projectId)}/artifacts/${encodeURIComponent(artifact.artifactId)}/revisions/${encodeURIComponent(artifact.revisionId)}${suffix}`;
    const response = await this.#deps.workspaceHandler({ method: "GET", path: url });
    if (response.statusCode !== 200) {
      providerFailure("artifact_export_failed", `Artifact export failed with status ${response.statusCode}.`);
    }
    return output("export", "export-artifact", { ...artifact, format: block.config.format, url });
  }
}

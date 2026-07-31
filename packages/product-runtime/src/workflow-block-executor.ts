import {
  WORKFLOW_CONTEXT_KINDS,
  WorkflowBlockExecutionError,
  type WorkflowBlockExecutionInput,
  type WorkflowBlockExecutor,
  type WorkflowContextValue,
  type WorkflowJsonValue,
  type WorkflowPortInput,
  type WorkflowPortOutput,
} from "@societas/workflow-graph";

import type { WorkflowResearchProvider } from "./workflow-research-provider.js";
import type { WorkflowListProvider } from "./workflow-list-provider.js";
import type { WorkflowTableProvider, WorkflowTableResult } from "./workflow-table-provider.js";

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
  listProvider: WorkflowListProvider;
  tableProvider: WorkflowTableProvider;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function httpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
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

interface WorkflowBatchEnvelope {
  batchId: string;
  providerId: string;
  mode: string;
  items: Array<{ itemId: string; context: WorkflowContextValue }>;
}

function batchEnvelope(context: WorkflowContextValue): WorkflowBatchEnvelope | undefined {
  const value = record(context.value);
  const claimsBatch = context.kind === "item-list" || (
    value !== undefined
    && ["batchId", "providerId", "mode", "items"].every((field) => Object.hasOwn(value, field))
  );
  if (!claimsBatch) return undefined;
  if (
    value === undefined
    || Reflect.ownKeys(value).some(
      (key) => key !== "batchId" && key !== "providerId" && key !== "mode" && key !== "items",
    )
    || typeof value["batchId"] !== "string"
    || value["batchId"].length === 0
    || typeof value["providerId"] !== "string"
    || value["providerId"].length === 0
    || typeof value["mode"] !== "string"
    || value["mode"].length === 0
    || !Array.isArray(value["items"])
    || value["items"].length < 1
    || value["items"].length > 50
  ) providerFailure("invalid_fanout_batch", "Workflow block received an invalid List batch.", false);
  const itemIds = new Set<string>();
  const items = value["items"].map((raw): { itemId: string; context: WorkflowContextValue } | undefined => {
    const item = record(raw);
    const itemContext = record(item?.["context"]);
    if (
      item === undefined
      || itemContext === undefined
      || Reflect.ownKeys(item).some((key) => key !== "itemId" && key !== "context")
      || Reflect.ownKeys(itemContext).some((key) => key !== "kind" && key !== "value")
      || typeof item["itemId"] !== "string"
      || item["itemId"].length === 0
      || itemIds.has(item["itemId"])
      || typeof itemContext["kind"] !== "string"
      || !WORKFLOW_CONTEXT_KINDS.includes(itemContext["kind"] as WorkflowContextValue["kind"])
      || itemContext["kind"] === "item-list"
      || !Object.hasOwn(itemContext, "value")
    ) return undefined;
    itemIds.add(item["itemId"]);
    return { itemId: item["itemId"], context: itemContext as unknown as WorkflowContextValue };
  });
  if (items.some((item) => item === undefined)) {
    providerFailure("invalid_fanout_batch", "Workflow block received an invalid List batch.", false);
  }
  return {
    batchId: value["batchId"],
    providerId: value["providerId"],
    mode: value["mode"],
    items: items as WorkflowBatchEnvelope["items"],
  };
}

function expandedBatchInputs(inputs: WorkflowPortInput[]): {
  envelope: WorkflowBatchEnvelope;
  itemId: string;
  inputs: WorkflowPortInput[];
}[] | undefined {
  const batches = inputs.flatMap((port) => port.values
    .map(batchEnvelope)
    .filter((value): value is WorkflowBatchEnvelope => value !== undefined));
  const envelope = batches[0];
  if (envelope === undefined) return undefined;
  const expectedItemIds = envelope.items.map((item) => item.itemId);
  for (const batch of batches) {
    if (
      batch.batchId !== envelope.batchId
      || batch.providerId !== envelope.providerId
      || batch.mode !== envelope.mode
      || batch.items.length !== envelope.items.length
      || batch.items.some((item, index) => item.itemId !== expectedItemIds[index])
    ) providerFailure("incompatible_fanout_batches", "Workflow block received incompatible List batches.", false);
  }
  return envelope.items.map((item, index) => ({
    envelope,
    itemId: item.itemId,
    inputs: inputs.map((port) => ({
      portId: port.portId,
      values: port.values.map((value) => {
        const batch = batchEnvelope(value);
        return batch === undefined ? structuredClone(value) : structuredClone(batch.items[index]!.context);
      }),
    })),
  }));
}

function flattenedTableContext(context: WorkflowContextValue): string[] {
  const batch = batchEnvelope(context);
  return batch === undefined
    ? [contextText(context)]
    : batch.items.flatMap((item) => flattenedTableContext(item.context));
}

function boundedTableContext(values: WorkflowContextValue[], maximum: number): string[] {
  let remaining = maximum;
  const result: string[] = [];
  for (const value of values.flatMap(flattenedTableContext)) {
    if (remaining === 0) break;
    const text = value.slice(0, remaining);
    if (text.length > 0) result.push(text);
    remaining -= text.length;
  }
  return result;
}

function closedTableResult(
  result: WorkflowTableResult,
  requestedColumns: readonly string[],
  maxRows: number,
  webSearch: boolean,
): WorkflowTableResult {
  if (
    Reflect.ownKeys(result).some(
      (key) => !["providerId", "mode", "webSearchUsed", "columns", "rows", "sources"].includes(String(key)),
    )
    || typeof result.providerId !== "string"
    || (result.mode !== "deterministic" && result.mode !== "live")
    || result.webSearchUsed !== webSearch
    || !Array.isArray(result.columns)
    || result.columns.length < 1
    || result.columns.length > 12
    || result.columns.some(
      (column) => typeof column !== "string" || column.length < 1 || column.length > 80 || column.trim() !== column,
    )
    || new Set(result.columns).size !== result.columns.length
    || !Array.isArray(result.rows)
    || result.rows.length < 1
    || result.rows.length > maxRows
    || !Array.isArray(result.sources)
    || result.sources.length > 100
  ) providerFailure("invalid_table_output", "Workflow Table provider output is invalid.", false);
  if (
    requestedColumns.length > 0
    && (requestedColumns.length !== result.columns.length
      || result.columns.some((column, index) => column !== requestedColumns[index]))
  ) providerFailure("invalid_table_output", "Workflow Table provider changed the requested columns.", false);
  const sourceUrls = new Set<string>();
  for (const source of result.sources) {
    if (
      typeof source !== "object"
      || source === null
      || Array.isArray(source)
      || Reflect.ownKeys(source).some((key) => key !== "url" && key !== "title")
      || typeof source.url !== "string"
      || !httpUrl(source.url)
      || typeof source.title !== "string"
      || source.url.length === 0
      || source.url.length > 2_048
      || source.title.length === 0
      || source.title.length > 300
      || sourceUrls.has(source.url)
    ) providerFailure("invalid_table_output", "Workflow Table sources are invalid.", false);
    sourceUrls.add(source.url);
  }
  for (const row of result.rows) {
    if (
      typeof row !== "object"
      || row === null
      || Array.isArray(row)
      || Reflect.ownKeys(row).some((key) => key !== "values" && key !== "sourceUrls")
      || !Array.isArray(row.values)
      || row.values.length !== result.columns.length
      || row.values.some((value) => typeof value !== "string" || value.length > 512)
      || !Array.isArray(row.sourceUrls)
      || row.sourceUrls.length > 8
      || row.sourceUrls.some((url) => typeof url !== "string" || !sourceUrls.has(url))
      || new Set(row.sourceUrls).size !== row.sourceUrls.length
    ) providerFailure("invalid_table_output", "Workflow Table rows are invalid.", false);
  }
  if (!webSearch && (result.sources.length > 0 || result.rows.some((row) => row.sourceUrls.length > 0))) {
    providerFailure("invalid_table_output", "Workflow Table returned Web sources when search was disabled.", false);
  }
  return result;
}

async function mapWithConcurrency<T, U>(
  values: T[],
  concurrency: number,
  action: (value: T, index: number, stopped: () => boolean) => Promise<U>,
): Promise<U[]> {
  const result = new Array<U>(values.length);
  let nextIndex = 0;
  let failure: unknown;
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (failure === undefined && nextIndex < values.length) {
      const index = nextIndex;
      nextIndex += 1;
      try {
        result[index] = await action(values[index]!, index, () => failure !== undefined);
      } catch (error) {
        failure ??= error;
      }
    }
  }));
  if (failure !== undefined) throw failure;
  return result;
}

class WorkflowRunParallelism {
  readonly #maximum: number;
  readonly #waiting: Array<() => void> = [];
  #active = 0;

  constructor(maximum: number) {
    this.#maximum = maximum;
  }

  async run<T>(action: () => Promise<T>): Promise<T> {
    if (this.#active >= this.#maximum) {
      await new Promise<void>((resolve) => this.#waiting.push(resolve));
    }
    this.#active += 1;
    try {
      return await action();
    } finally {
      this.#active -= 1;
      this.#waiting.shift()?.();
    }
  }
}

interface WorkflowRunParallelismEntry {
  maximum: number;
  users: number;
  parallelism: WorkflowRunParallelism;
}

export class ProductWorkflowBlockExecutor implements WorkflowBlockExecutor {
  readonly #config: ProductWorkflowBlockExecutorConfig;
  readonly #deps: ProductWorkflowBlockExecutorDeps;
  readonly #runParallelism = new Map<string, WorkflowRunParallelismEntry>();

  constructor(config: ProductWorkflowBlockExecutorConfig, deps: ProductWorkflowBlockExecutorDeps) {
    this.#config = config;
    this.#deps = deps;
  }

  async #runWithinRunLimit<T>(input: WorkflowBlockExecutionInput, action: () => Promise<T>): Promise<T> {
    let entry = this.#runParallelism.get(input.runId);
    if (entry === undefined) {
      entry = {
        maximum: input.maxParallelism,
        users: 0,
        parallelism: new WorkflowRunParallelism(input.maxParallelism),
      };
      this.#runParallelism.set(input.runId, entry);
    } else if (entry.maximum !== input.maxParallelism) {
      providerFailure("inconsistent_run_parallelism", "Workflow Run parallelism changed during execution.", false);
    }
    entry.users += 1;
    try {
      return await entry.parallelism.run(action);
    } finally {
      entry.users -= 1;
      if (entry.users === 0 && this.#runParallelism.get(input.runId) === entry) {
        this.#runParallelism.delete(input.runId);
      }
    }
  }

  async executeBlock(input: WorkflowBlockExecutionInput): Promise<WorkflowPortOutput[]> {
    const expanded = input.block.kind === "table" ? undefined : expandedBatchInputs(input.inputs);
    if (expanded === undefined) {
      return this.#runWithinRunLimit(input, () => this.#executeSingleBlock(input));
    }
    const itemOutputs = await mapWithConcurrency(
      expanded,
      input.maxParallelism,
      async (item, _index, stopped) => {
        try {
          return await this.#runWithinRunLimit(input, () => {
            if (stopped()) throw new Error("Workflow List fan-out stopped after an item failure.");
            return this.#executeSingleBlock({
              ...input,
              fanoutItemId: item.itemId,
              inputs: item.inputs,
            });
          });
        } catch (error) {
          if (error instanceof WorkflowBlockExecutionError) {
            throw new WorkflowBlockExecutionError(
              error.code,
              `${item.itemId}: ${error.message}`,
              error.retryable,
            );
          }
          throw new Error(
            `${item.itemId}: ${error instanceof Error ? error.message : "Workflow List item failed."}`,
          );
        }
      },
    );
    const first = itemOutputs[0];
    if (first === undefined) providerFailure("empty_fanout", "Workflow List fan-out produced no items.", false);
    return first.map((output, outputIndex) => ({
      portId: output.portId,
      context: {
        kind: output.context.kind,
        value: {
          batchId: expanded[0]!.envelope.batchId,
          providerId: expanded[0]!.envelope.providerId,
          mode: expanded[0]!.envelope.mode,
          items: itemOutputs.map((outputs, itemIndex) => {
            const candidate = outputs[outputIndex];
            if (candidate === undefined || candidate.portId !== output.portId) {
              providerFailure("inconsistent_fanout_output", "Workflow List fan-out outputs are inconsistent.", false);
            }
            return {
              itemId: expanded[0]!.envelope.items[itemIndex]!.itemId,
              context: candidate.context,
            };
          }),
        } as unknown as WorkflowJsonValue,
      },
    }));
  }

  async #executeSingleBlock(input: WorkflowBlockExecutionInput): Promise<WorkflowPortOutput[]> {
    const { block } = input;
    if (block.kind === "input") return output("value", "text", block.config.text);
    if (block.kind === "source") return output("sources", "source-set", [...block.config.sourceRefs]);
    if (block.kind === "list") {
      const manualItems = block.config.items.slice(0, block.config.maxItems);
      let providerId = "manual";
      let mode = "manual";
      let items = manualItems;
      if (items.length === 0) {
        const context = inputValues(input, "context")
          .map(contextText)
          .filter(Boolean)
          .join("\n\n")
          .slice(0, 12_000);
        try {
          const generated = await this.#deps.listProvider.generate({
            prompt: block.config.prompt,
            context: context.length === 0 ? [] : [context],
            maxItems: block.config.maxItems,
            signal: input.signal,
            ...(input.modelRoute === undefined ? {} : { modelId: input.modelRoute.modelId }),
          });
          if (
            generated.providerId !== this.#deps.listProvider.id
            || (generated.mode !== "deterministic" && generated.mode !== "live")
          ) throw new Error("Workflow List provider provenance is invalid");
          providerId = generated.providerId;
          mode = generated.mode;
          items = generated.items;
        } catch (error) {
          providerFailure(
            "list_provider_failed",
            error instanceof Error ? error.message : "Workflow List provider failed.",
          );
        }
      }
      if (
        items.length < 1
        || items.length > block.config.maxItems
        || items.some((item) => typeof item !== "string" || item.trim().length === 0 || item.length > 512)
      ) providerFailure("invalid_list_items", "Workflow List items are invalid.", false);
      return output("items", "item-list", {
        batchId: `${input.runId}:${block.blockId}:${input.attemptNumber}`,
        providerId,
        mode,
        items: items.map((item, index) => ({
          itemId: `item-${index + 1}`,
          context: { kind: "text", value: item.trim() },
        })),
      });
    }
    if (block.kind === "table") {
      const manualRows = block.config.rows.map((row) => [...row]);
      let providerId = "manual";
      let mode = "manual";
      let webSearchUsed = false;
      let columns = [...block.config.columns];
      let rows = manualRows.map((values) => ({ values, sourceUrls: [] as string[] }));
      let sources: WorkflowTableResult["sources"] = [];
      if (manualRows.length === 0 || block.config.webSearch) {
        if (block.config.webSearch && !this.#deps.tableProvider.supportsWebSearch) {
          providerFailure(
            "table_web_search_unavailable",
            "Workflow Table Web search is unavailable for the configured provider.",
            false,
          );
        }
        try {
          const generated = closedTableResult(await this.#deps.tableProvider.generate({
            prompt: block.config.prompt,
            context: boundedTableContext(inputValues(input, "context"), 120_000),
            columns: block.config.columns,
            manualRows,
            maxRows: block.config.maxRows,
            webSearch: block.config.webSearch,
            signal: input.signal,
            ...(input.modelRoute === undefined ? {} : { modelId: input.modelRoute.modelId }),
          }), block.config.columns, block.config.maxRows, block.config.webSearch);
          if (generated.providerId !== this.#deps.tableProvider.id) {
            providerFailure("invalid_table_output", "Workflow Table provider provenance is invalid.", false);
          }
          providerId = generated.providerId;
          mode = generated.mode;
          webSearchUsed = generated.webSearchUsed;
          columns = generated.columns;
          rows = generated.rows;
          sources = generated.sources;
        } catch (error) {
          if (error instanceof WorkflowBlockExecutionError) throw error;
          providerFailure(
            "table_provider_failed",
            error instanceof Error ? error.message : "Workflow Table provider failed.",
          );
        }
      }
      if (columns.length < 1 || rows.length < 1) {
        providerFailure("invalid_table_output", "Workflow Table requires at least one column and row.", false);
      }
      const columnDefinitions = columns.map((label, index) => ({ columnId: `column-${index + 1}`, label }));
      return output("table", "table-data", {
        tableId: `${input.runId}:${block.blockId}:${input.attemptNumber}`,
        providerId,
        mode,
        webSearchUsed,
        columns: columnDefinitions,
        rows: rows.map((row, rowIndex) => ({
          rowId: `row-${rowIndex + 1}`,
          cells: row.values.map((value, columnIndex) => ({
            columnId: columnDefinitions[columnIndex]!.columnId,
            value,
          })),
          sourceUrls: [...row.sourceUrls],
        })),
        sources: sources.map((source) => ({ ...source })),
      });
    }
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
          idempotencyKey: ["workflow", input.runId, block.blockId, input.fanoutItemId]
            .filter((part) => part !== undefined)
            .join(":"),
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

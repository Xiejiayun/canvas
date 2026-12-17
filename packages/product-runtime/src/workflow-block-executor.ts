import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { validateEditableArtifactDocument, type NativeArtifactDocument } from "@societas/editable-artifact-contracts";
import { validatePrototypeArtifactDocument } from "@societas/prototype-artifacts";

import type { Artifact, ArtifactRevision, ImageRecipe, ImageRecipeStep, Provenance } from "@societas/artifacts";
import type {
  StoredImageArtifactRevision,
  WriteImageArtifactRevisionInput,
} from "@societas/persistence-postgres";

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
import type {
  WorkflowDeepResearchDocument,
  WorkflowDeepResearchProvider,
  WorkflowDeepResearchResult,
} from "./workflow-deep-research-provider.js";
import {
  validateWorkflowBrowserResult,
  type WorkflowBrowserProvider,
} from "./workflow-browser-provider.js";
import { imageAssetView } from "./image-asset-handler.js";
import { DIAGRAM_JSON_BUILDER_VERSION, DIAGRAM_SVG_BUILDER_VERSION, diagramExportFilename } from "./diagram-export.js";
import {
  ensureRasterWorkflowImage,
  materializeLocalImageRecipe,
  type WorkflowImageBinary,
  type WorkflowImageProvider,
} from "./workflow-image-provider.js";
import { extractWebPageText } from "./research-url-importer.js";
import type { StructuredWorkflowProviders } from "./workflow-structured-provider.js";

interface HandlerResponse {
  statusCode: number;
  body: unknown;
  headers?: Record<string, string>;
}

export interface ProductWorkflowBlockExecutorConfig {
  projectId: string;
  actorId?: string;
  allowServiceModels?: boolean;
  defaultModelId?: string;
  allowedModelIds?: readonly string[];
}

export interface ProductWorkflowBlockExecutorDeps {
  workspaceHandler(raw: unknown): Promise<HandlerResponse>;
  nativeEdit?(input: WorkflowBlockExecutionInput): Promise<WorkflowPortOutput[]>;
  nativeReview?(reference: { artifactId: string; revisionId: string }): Promise<void>;
  nativeExport?(input: WorkflowBlockExecutionInput, reference: { artifactId: string; revisionId: string }, document: NativeArtifactDocument): Promise<WorkflowPortOutput[]>;
  researchProvider: WorkflowResearchProvider;
  listProvider: WorkflowListProvider;
  tableProvider: WorkflowTableProvider;
  personalStructuredProviders?(input: WorkflowBlockExecutionInput): Promise<StructuredWorkflowProviders>;
  deepResearchProvider: WorkflowDeepResearchProvider;
  browserProvider: WorkflowBrowserProvider;
  imageProvider?: WorkflowImageProvider;
  imageAssets?: {
    getRevision(projectId: string, revisionId: string): Promise<StoredImageArtifactRevision | undefined>;
    readContent(projectId: string, revisionId: string, actorId: string): Promise<{ record: StoredImageArtifactRevision; bytes: Uint8Array } | undefined>;
    writeRevision(input: WriteImageArtifactRevisionInput, execution: WorkflowBlockExecutionInput): Promise<StoredImageArtifactRevision>;
  };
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

function imageReference(context: WorkflowContextValue | undefined): { artifactId: string; revisionId: string } {
  const value = record(context?.value);
  if (
    context?.kind !== "image-result"
    || typeof value?.["artifactId"] !== "string"
    || typeof value["revisionId"] !== "string"
  ) {
    throw new WorkflowBlockExecutionError(
      "invalid_image_context",
      "Image block requires a persisted Image result context.",
      false,
    );
  }
  return { artifactId: value["artifactId"], revisionId: value["revisionId"] };
}

function sha256(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function stableImageId(prefix: string, value: string): string {
  return `${prefix}:${createHash("sha256").update(value).digest("hex").slice(0, 32)}`;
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

function boundedDeepResearchContext(values: WorkflowContextValue[], maximum: number): string[] {
  return boundedTableContext(values.filter((value) => value.kind !== "source-set"), maximum);
}

function sourceIds(values: WorkflowContextValue[]): string[] {
  return values.flatMap((context) => context.kind === "source-set" && Array.isArray(context.value)
    ? context.value.filter((value): value is string => typeof value === "string")
    : []);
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

function boundedResultText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maximum;
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function validCitations(value: unknown, allowed: ReadonlySet<string>, maximum: number): value is string[] {
  return Array.isArray(value)
    && value.length <= maximum
    && value.every((item) => typeof item === "string" && allowed.has(item))
    && new Set(value).size === value.length;
}

function closedDeepResearchResult(
  result: WorkflowDeepResearchResult,
  providerId: string,
  plannerModelId: string,
  writerModelId: string,
  config: {
    webSearch: boolean;
    documentSearch: boolean;
    allowedDomains: string[];
    blockedDomains: string[];
    categories: string[];
    startDate: string;
    endDate: string;
    maxSteps: number;
  },
  documents: readonly WorkflowDeepResearchDocument[],
): WorkflowDeepResearchResult {
  if (
    typeof result !== "object"
    || result === null
    || Array.isArray(result)
    || Reflect.ownKeys(result).some(
      (key) => ![
        "providerId", "mode", "plannerModelId", "writerModelId", "webSearchUsed", "documentSearchUsed",
        "search", "plan", "steps", "report", "sources",
      ].includes(String(key)),
    )
    || result.providerId !== providerId
    || (result.mode !== "simulated" && result.mode !== "live")
    || result.plannerModelId !== plannerModelId
    || result.writerModelId !== writerModelId
    || result.webSearchUsed !== config.webSearch
    || result.documentSearchUsed !== (documents.length > 0)
    || typeof result.search !== "object"
    || result.search === null
    || Array.isArray(result.search)
    || Reflect.ownKeys(result.search).some(
      (key) => !["web", "documents", "allowedDomains", "blockedDomains", "categories", "startDate", "endDate"].includes(String(key)),
    )
    || result.search.web !== config.webSearch
    || result.search.documents !== config.documentSearch
    || !sameStrings(result.search.allowedDomains, config.allowedDomains)
    || !sameStrings(result.search.blockedDomains, config.blockedDomains)
    || !sameStrings(result.search.categories, config.categories)
    || result.search.startDate !== config.startDate
    || result.search.endDate !== config.endDate
  ) providerFailure("invalid_deep_research_output", "Deep Research provider provenance or search scope is invalid.", false);
  if (
    typeof result.sources !== "object"
    || result.sources === null
    || Array.isArray(result.sources)
    || Reflect.ownKeys(result.sources).some((key) => key !== "web" && key !== "documents")
    || !Array.isArray(result.sources.web)
    || result.sources.web.length > 300
    || !Array.isArray(result.sources.documents)
    || result.sources.documents.length !== documents.length
  ) providerFailure("invalid_deep_research_output", "Deep Research sources are invalid.", false);
  const webUrls = new Set<string>();
  for (const source of result.sources.web) {
    if (
      typeof source !== "object"
      || source === null
      || Array.isArray(source)
      || Reflect.ownKeys(source).some((key) => key !== "url" && key !== "title")
      || typeof source.url !== "string"
      || !httpUrl(source.url)
      || source.url.length > 2_048
      || !boundedResultText(source.title, 300)
      || webUrls.has(source.url)
    ) providerFailure("invalid_deep_research_output", "Deep Research Web sources are invalid.", false);
    webUrls.add(source.url);
  }
  const documentIds = new Set(documents.map((document) => document.sourceId));
  result.sources.documents.forEach((source, index) => {
    const expected = documents[index]!;
    if (
      typeof source !== "object"
      || source === null
      || Array.isArray(source)
      || Reflect.ownKeys(source).some(
        (key) => ![
          "sourceId", "revisionId", "kind", "title", "contentHash", "inputCharacters", "processedCharacters", "truncated",
        ].includes(String(key)),
      )
      || source.sourceId !== expected.sourceId
      || source.revisionId !== expected.revisionId
      || source.kind !== expected.kind
      || source.title !== expected.title
      || source.contentHash !== expected.contentHash
      || source.inputCharacters !== expected.inputCharacters
      || source.processedCharacters !== expected.text.length
      || source.truncated !== expected.truncated
    ) providerFailure("invalid_deep_research_output", "Deep Research document provenance is invalid.", false);
  });
  if (
    typeof result.plan !== "object"
    || result.plan === null
    || Array.isArray(result.plan)
    || Reflect.ownKeys(result.plan).some((key) => key !== "title" && key !== "objective" && key !== "steps")
    || !boundedResultText(result.plan.title, 240)
    || !boundedResultText(result.plan.objective, 1_200)
    || !Array.isArray(result.plan.steps)
    || result.plan.steps.length < 1
    || result.plan.steps.length > config.maxSteps
    || !Array.isArray(result.steps)
    || result.steps.length !== result.plan.steps.length
  ) providerFailure("invalid_deep_research_output", "Deep Research plan is invalid.", false);
  const stepIds = new Set<string>();
  result.plan.steps.forEach((step, index) => {
    const completed = result.steps[index];
    if (
      typeof step !== "object"
      || step === null
      || Array.isArray(step)
      || Reflect.ownKeys(step).some((key) => key !== "stepId" && key !== "question")
      || !boundedResultText(step.stepId, 80)
      || stepIds.has(step.stepId)
      || !boundedResultText(step.question, 800)
      || typeof completed !== "object"
      || completed === null
      || Array.isArray(completed)
      || Reflect.ownKeys(completed).some(
        (key) => !["stepId", "question", "summary", "findings", "sourceUrls", "sourceRefs"].includes(String(key)),
      )
      || completed.stepId !== step.stepId
      || completed.question !== step.question
      || !boundedResultText(completed.summary, 4_000)
      || !validCitations(completed.sourceUrls, webUrls, 48)
      || !validCitations(completed.sourceRefs, documentIds, 72)
      || !Array.isArray(completed.findings)
      || completed.findings.length > 6
    ) providerFailure("invalid_deep_research_output", "Deep Research steps are invalid.", false);
    stepIds.add(step.stepId);
    for (const finding of completed.findings) {
      if (
        typeof finding !== "object"
        || finding === null
        || Array.isArray(finding)
        || Reflect.ownKeys(finding).some(
          (key) => !["claim", "evidence", "sourceUrls", "sourceRefs"].includes(String(key)),
        )
        || !boundedResultText(finding.claim, 1_200)
        || !boundedResultText(finding.evidence, 2_400)
        || !validCitations(finding.sourceUrls, webUrls, 8)
        || !validCitations(finding.sourceRefs, documentIds, 12)
      ) providerFailure("invalid_deep_research_output", "Deep Research findings are invalid.", false);
    }
  });
  if (
    typeof result.report !== "object"
    || result.report === null
    || Array.isArray(result.report)
    || Reflect.ownKeys(result.report).some(
      (key) => !["title", "executiveSummary", "sections", "limitations"].includes(String(key)),
    )
    || !boundedResultText(result.report.title, 240)
    || !boundedResultText(result.report.executiveSummary, 4_000)
    || !Array.isArray(result.report.sections)
    || result.report.sections.length < 1
    || result.report.sections.length > 12
    || !Array.isArray(result.report.limitations)
    || result.report.limitations.length > 8
    || result.report.limitations.some((limitation) => !boundedResultText(limitation, 800))
  ) providerFailure("invalid_deep_research_output", "Deep Research report is invalid.", false);
  for (const section of result.report.sections) {
    if (
      typeof section !== "object"
      || section === null
      || Array.isArray(section)
      || Reflect.ownKeys(section).some(
        (key) => !["heading", "body", "sourceUrls", "sourceRefs"].includes(String(key)),
      )
      || !boundedResultText(section.heading, 240)
      || !boundedResultText(section.body, 8_000)
      || !validCitations(section.sourceUrls, webUrls, 20)
      || !validCitations(section.sourceRefs, documentIds, 30)
    ) providerFailure("invalid_deep_research_output", "Deep Research report sections are invalid.", false);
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

  #deepResearchModel(configured: string, input: WorkflowBlockExecutionInput): string {
    const modelId = configured
      || input.modelRoute?.modelId
      || this.#config.defaultModelId
      || this.#deps.deepResearchProvider.id;
    if (
      this.#config.allowedModelIds !== undefined
      && !this.#config.allowedModelIds.includes(modelId)
    ) providerFailure("deep_research_model_unavailable", `Deep Research model ${modelId} is not enabled.`, false);
    return modelId;
  }

  #browserModel(configured: string, input: WorkflowBlockExecutionInput): string {
    const modelId = configured
      || input.modelRoute?.modelId
      || this.#config.defaultModelId
      || this.#deps.browserProvider.id;
    if (
      this.#config.allowedModelIds !== undefined
      && !this.#config.allowedModelIds.includes(modelId)
    ) providerFailure("browser_model_unavailable", `Browser model ${modelId} is not enabled.`, false);
    return modelId;
  }

  async #listedResearchSourceIds(path: string): Promise<string[]> {
    const response = await this.#deps.workspaceHandler({ method: "GET", path });
    const body = record(response.body);
    if (response.statusCode !== 200 || !Array.isArray(body?.["sources"])) {
      providerFailure("deep_research_document_search_failed", "Deep Research could not search Project documents.");
    }
    const ids = body["sources"].map((raw) => {
      const source = record(record(raw)?.["source"]);
      return typeof source?.["id"] === "string" ? source["id"] : undefined;
    });
    if (ids.some((id) => id === undefined)) {
      providerFailure("deep_research_document_search_failed", "Deep Research document search returned invalid records.", false);
    }
    return [...new Set(ids as string[])];
  }

  async #readResearchDocument(sourceId: string): Promise<WorkflowDeepResearchDocument> {
    const response = await this.#deps.workspaceHandler({
      method: "GET",
      path: `/api/projects/${encodeURIComponent(this.#config.projectId)}/research-sources/${encodeURIComponent(sourceId)}`,
    });
    const body = record(response.body);
    const source = record(body?.["source"]);
    const revision = record(body?.["revision"]);
    if (
      response.statusCode !== 200
      || body === undefined
      || source?.["id"] !== sourceId
      || typeof source["kind"] !== "string"
      || !["note", "file", "web_page", "youtube_transcript", "folder_synthesis"].includes(source["kind"])
      || !boundedResultText(source["title"], 240)
      || typeof revision?.["id"] !== "string"
      || revision["sourceId"] !== sourceId
      || revision["kind"] !== source["kind"]
      || typeof revision["contentHash"] !== "string"
      || !/^sha256:[a-f0-9]{64}$/u.test(revision["contentHash"])
    ) providerFailure("deep_research_document_unavailable", `Deep Research source ${sourceId} is unavailable or invalid.`, false);
    let text: string;
    if (typeof body["text"] === "string") {
      text = body["text"];
    } else if (typeof body["contentBase64"] === "string") {
      const bytes = Buffer.from(body["contentBase64"], "base64");
      if (bytes.toString("base64") !== body["contentBase64"]) {
        providerFailure("deep_research_document_unavailable", `Deep Research source ${sourceId} has invalid bytes.`, false);
      }
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        providerFailure("deep_research_document_unavailable", `Deep Research source ${sourceId} is not UTF-8 text.`, false);
      }
    } else {
      providerFailure("deep_research_document_unavailable", `Deep Research source ${sourceId} has no readable content.`, false);
    }
    if (source["kind"] === "web_page") text = extractWebPageText(text, source["title"]).text;
    if (text.trim().length === 0) {
      providerFailure("deep_research_document_unavailable", `Deep Research source ${sourceId} has no searchable text.`, false);
    }
    return {
      sourceId,
      revisionId: revision["id"],
      kind: source["kind"],
      title: source["title"],
      contentHash: revision["contentHash"],
      text,
      inputCharacters: text.length,
      truncated: false,
    };
  }

  async #deepResearchDocuments(
    input: WorkflowBlockExecutionInput,
    topic: string,
  ): Promise<WorkflowDeepResearchDocument[]> {
    if (input.block.kind !== "deep-research") throw new Error("Deep Research document resolution requires its block");
    const connected = sourceIds([
      ...inputValues(input, "sources"),
      ...inputValues(input, "context"),
    ]);
    const selected = input.block.config.documentSearch ? input.block.config.documentSourceIds : [];
    let ids = [...new Set([...connected, ...selected])];
    if (input.block.config.documentSearch && ids.length === 0) {
      const query = topic.trim().slice(0, 400);
      if (query.length > 0) {
        ids = await this.#listedResearchSourceIds(
          `/api/projects/${encodeURIComponent(this.#config.projectId)}/research-sources?query=${encodeURIComponent(query)}&limit=24`,
        );
      }
      if (ids.length === 0) {
        ids = await this.#listedResearchSourceIds(
          `/api/projects/${encodeURIComponent(this.#config.projectId)}/research-sources?limit=24`,
        );
      }
    }
    if (ids.length > 24 || ids.some((id) => id.length === 0 || id.length > 240)) {
      providerFailure("deep_research_documents_invalid", "Deep Research accepts at most 24 bounded Project document references.", false);
    }
    if (ids.length === 0) return [];
    const documents = await mapWithConcurrency(ids, 4, async (sourceId) => this.#readResearchDocument(sourceId));
    const perDocumentLimit = Math.max(1, Math.min(20_000, Math.floor(240_000 / documents.length)));
    return documents.map((document) => ({
      ...document,
      text: document.text.slice(0, perDocumentLimit),
      truncated: document.text.length > perDocumentLimit,
    }));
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

  async #executeImage(input: WorkflowBlockExecutionInput): Promise<WorkflowPortOutput[]> {
    if (input.block.kind !== "image") throw new Error("Image execution requires an Image block");
    const config = input.block.config;
    const prompt = [
      config.prompt,
      ...inputValues(input, "instructions").map(contextText),
      config.expand.enabled && config.expand.fillMode === "generate" ? config.expand.prompt : "",
    ].filter((value) => value.trim().length > 0).join("\n\n").slice(0, 8_000);
    const useProvider = config.mode === "generate"
      || prompt.length > 0
      || (config.expand.enabled && config.expand.fillMode === "generate");
    // Local recipes do not need an account model. Reject model operations before
    // recovery too, so a saved result cannot bypass the current provider policy.
    if (useProvider && this.#config.allowServiceModels === false) {
      throw new WorkflowBlockExecutionError("account_model_not_supported",
        "Personal workflows support local image edits only. Use Edit with a blank prompt and local crop, adjustments or expansion.", false);
    }
    const provider = this.#deps.imageProvider;
    const assets = this.#deps.imageAssets;
    const actorId = this.#config.actorId;
    if (assets === undefined || actorId === undefined) {
      providerFailure("image_assets_unavailable", "Image assets are not configured for this runtime.", false);
    }
    const lineageKeyFor = (attemptNumber: number) => [
      input.runId,
      input.block.blockId,
      attemptNumber,
      input.fanoutItemId ?? "single",
    ].join(":");
    for (let attemptNumber = input.attemptNumber; attemptNumber >= 1; attemptNumber -= 1) {
      const recovered = await assets.getRevision(
        this.#config.projectId,
        stableImageId("image-revision", lineageKeyFor(attemptNumber)),
      );
      if (recovered === undefined) continue;
      const metadata = recovered.revision.metadata;
      const providerMode = metadata["providerMode"];
      const requestId = metadata["requestId"];
      const revisedPrompt = metadata["revisedPrompt"];
      return output("image", "image-result", {
        ...imageAssetView(recovered),
        providerId: recovered.revision.provenance.providerId ?? "canvas-image-recipe",
        modelId: recovered.revision.provenance.modelOrAgentId ?? "local-svg-v1",
        mode: providerMode === "live" ? "live" : "simulated",
        prompt: typeof metadata["prompt"] === "string" ? metadata["prompt"] : input.block.config.prompt,
        ...(typeof requestId === "string" ? { requestId } : {}),
        ...(typeof revisedPrompt === "string" ? { revisedPrompt } : {}),
      } as unknown as WorkflowJsonValue);
    }
    const connected = inputValues(input, "image")[0];
    const connectedReference = connected === undefined ? undefined : imageReference(connected);
    if (connectedReference !== undefined && config.sourceRevisionId.length > 0 && connectedReference.revisionId !== config.sourceRevisionId) {
      providerFailure("image_source_conflict", "Connected and pinned Image source revisions disagree.", false);
    }
    const sourceRevisionId = connectedReference?.revisionId || config.sourceRevisionId || undefined;
    const source = sourceRevisionId === undefined ? undefined : await assets.readContent(this.#config.projectId, sourceRevisionId, actorId);
    if (sourceRevisionId !== undefined && source === undefined) providerFailure("image_source_not_found", "Image source revision was not found.", false);
    if (source !== undefined && source.record.artifact.currentRevisionId !== source.record.revision.id) {
      providerFailure("image_source_not_current", "Image edits must extend the current artifact revision.", false);
    }
    if (connectedReference !== undefined && source?.record.artifact.id !== connectedReference.artifactId) {
      providerFailure("image_source_conflict", "Connected Image source does not match its persisted artifact.", false);
    }
    if (config.mode === "generate" && source !== undefined) providerFailure("image_source_unexpected", "Generate mode cannot use a source Image.", false);
    if (config.mode === "edit" && source === undefined) providerFailure("image_source_required", "Edit mode requires a connected or uploaded source Image.", false);
    const mask = config.maskRevisionId.length === 0
      ? undefined
      : await assets.readContent(this.#config.projectId, config.maskRevisionId, actorId);
    if (config.maskRevisionId.length > 0 && mask === undefined) providerFailure("image_mask_not_found", "Image mask revision was not found.", false);
    if (config.mode === "generate" && prompt.length === 0) providerFailure("image_prompt_required", "Image generation requires a prompt.", false);
    if (mask !== undefined && source !== undefined && (
      mask.record.width !== source.record.width
      || mask.record.height !== source.record.height
      || (provider?.mode === "live" && (mask.record.mediaType !== "image/png" || source.record.mediaType !== "image/png"))
    )) providerFailure("image_mask_invalid", "Live Image masks must be same-size PNG files matching the source.", false);
    const sourceBinary: WorkflowImageBinary | undefined = source === undefined ? undefined : {
      bytes: source.bytes,
      mediaType: source.record.mediaType,
      width: source.record.width,
      height: source.record.height,
    };
    const maskBinary: WorkflowImageBinary | undefined = mask === undefined ? undefined : {
      bytes: mask.bytes,
      mediaType: mask.record.mediaType,
      width: mask.record.width,
      height: mask.record.height,
    };
    const providerSourceBinary = useProvider && provider?.mode === "live" && sourceBinary?.mediaType === "image/svg+xml"
      ? ensureRasterWorkflowImage(sourceBinary)
      : sourceBinary;
    const providerMaskBinary = useProvider && provider?.mode === "live" && maskBinary?.mediaType === "image/svg+xml"
      ? ensureRasterWorkflowImage(maskBinary)
      : maskBinary;
    let raw: WorkflowImageBinary;
    let providerId = "canvas-image-recipe";
    let modelId = "local-svg-v1";
    let mode: "simulated" | "live" = "simulated";
    let requestId: string | undefined;
    let revisedPrompt: string | undefined;
    if (useProvider) {
      const activeProvider = provider;
      if (activeProvider === undefined || !activeProvider.enabled) {
        providerFailure("image_generation_unavailable", "Image generation is not configured for this runtime. Upload an image and use local crop, adjustments, or expansion instead.", false);
      }
      try {
        const generated = providerSourceBinary === undefined
          ? await activeProvider.generate({ prompt, size: config.size, quality: config.quality, format: config.format, signal: input.signal })
          : await activeProvider.edit({ prompt, size: config.size, quality: config.quality, format: config.format, signal: input.signal, source: providerSourceBinary, ...(providerMaskBinary === undefined ? {} : { mask: providerMaskBinary }) });
        if (generated.providerId !== activeProvider.id || generated.modelId !== activeProvider.modelId) {
          providerFailure("invalid_image_output", "Image provider provenance is invalid.", false);
        }
        raw = generated;
        providerId = generated.providerId;
        modelId = generated.modelId;
        mode = generated.mode;
        requestId = generated.requestId;
        revisedPrompt = generated.revisedPrompt;
      } catch (error) {
        if (error instanceof WorkflowBlockExecutionError) throw error;
        const message = error instanceof Error ? error.message : "Image provider failed.";
        providerFailure(message.startsWith("moderation_blocked:") ? "image_moderation_blocked" : "image_provider_failed", message, !message.startsWith("moderation_blocked:"));
      }
    } else {
      raw = sourceBinary!;
    }
    const materialized = materializeLocalImageRecipe(raw, config);
    const outputHash = sha256(materialized.image.bytes);
    const rawHash = sha256(raw.bytes);
    const sourceHash = source?.record.revision.outputBlobIds[0];
    const maskHash = mask?.record.revision.outputBlobIds[0];
    const steps: ImageRecipeStep[] = [];
    if (source !== undefined && useProvider && maskHash !== undefined) steps.push({ type: "inpaint", maskBlobId: maskHash, prompt });
    else if (source !== undefined && useProvider && !(config.expand.enabled && config.expand.fillMode === "generate")) {
      steps.push({ type: "replace", replacementBlobId: rawHash });
    }
    steps.push(...materialized.steps);
    const recipeSourceHash = sourceHash ?? rawHash;
    const providerCreatedRaw = useProvider;
    const sourceBlobIds = [...new Set([
      recipeSourceHash,
      ...(maskHash === undefined ? [] : [maskHash]),
      ...(providerCreatedRaw ? [rawHash] : []),
    ])];
    const lineageKey = lineageKeyFor(input.attemptNumber);
    const revisionId = stableImageId("image-revision", lineageKey);
    const artifactId = source?.record.artifact.id ?? stableImageId("image", lineageKey);
    const createdAt = new Date().toISOString();
    const recipe: ImageRecipe = { kind: "image", schemaVersion: 1, sourceBlobId: recipeSourceHash, steps };
    const provenance: Provenance = {
      schemaVersion: 1,
      source: "agent",
      providerId,
      modelOrAgentId: modelId,
      toolVersions: { "canvas-image-workflow": "1.0.1" },
      inputRevisionIds: [
        ...(sourceRevisionId === undefined ? [] : [sourceRevisionId]),
        ...(config.maskRevisionId.length === 0 ? [] : [config.maskRevisionId]),
      ],
      safetyResults: [{ checkId: "provider-moderation", status: useProvider ? "passed" : "not_run" }],
      recipeSchemaVersion: 1,
    };
    const artifact: Artifact = {
      id: artifactId,
      projectId: this.#config.projectId,
      kind: "image",
      currentRevisionId: revisionId,
      createdBy: source?.record.artifact.createdBy ?? actorId,
      createdAt: source?.record.artifact.createdAt ?? createdAt,
    };
    const revision: ArtifactRevision = {
      id: revisionId,
      artifactId,
      revisionNumber: (source?.record.revision.revisionNumber ?? 0) + 1,
      ...(sourceRevisionId === undefined ? {} : { parentRevisionId: sourceRevisionId }),
      schemaVersion: 1,
      recipe,
      sourceBlobIds,
      outputBlobIds: [outputHash],
      previewBlobIds: [outputHash],
      metadata: {
        prompt,
        mediaType: materialized.image.mediaType,
        width: materialized.image.width,
        height: materialized.image.height,
        sizeBytes: materialized.image.bytes.length,
        providerMode: mode,
        ...(requestId === undefined ? {} : { requestId }),
        ...(revisedPrompt === undefined ? {} : { revisedPrompt }),
      },
      contentHash: outputHash,
      provenance,
      createdBy: actorId,
      createdAt,
    };
    const saved = await assets.writeRevision({
      artifact,
      revision,
      actorId,
      idempotencyKey: `workflow-image:${lineageKey}`,
      bytes: materialized.image.bytes,
      mediaType: materialized.image.mediaType,
      width: materialized.image.width,
      height: materialized.image.height,
      sizeBytes: materialized.image.bytes.length,
      additionalBlobs: !providerCreatedRaw || rawHash === outputHash
        ? []
        : [{ hash: rawHash, bytes: raw.bytes, mediaType: raw.mediaType }],
    }, input);
    return output("image", "image-result", {
      ...imageAssetView(saved),
      providerId,
      modelId,
      mode,
      prompt,
      ...(requestId === undefined ? {} : { requestId }),
      ...(revisedPrompt === undefined ? {} : { revisedPrompt }),
    } as unknown as WorkflowJsonValue);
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
    if (block.kind === "native-edit") {
      if (this.#deps.nativeEdit === undefined) throw new WorkflowBlockExecutionError("native_edit_unavailable", "Native editing is unavailable in this runtime.", false);
      return this.#deps.nativeEdit(input);
    }
    if (this.#config.allowServiceModels === false && (
      (block.kind === "list" && block.config.items.length === 0 && this.#deps.personalStructuredProviders === undefined)
      || (block.kind === "table" && (block.config.rows.length === 0 || block.config.webSearch) && this.#deps.personalStructuredProviders === undefined)
      || block.kind === "research" || block.kind === "deep-research"
      || block.kind === "browser"
    )) {
      throw new WorkflowBlockExecutionError(
        "account_model_not_supported",
        "This AI block does not support the configured personal model connection.",
        false,
      );
    }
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
          const provider = this.#config.allowServiceModels === false ? (await this.#deps.personalStructuredProviders!(input)).listProvider : this.#deps.listProvider;
          if (this.#config.allowServiceModels === false && input.modelRoute && input.modelRoute.providerId !== provider.id) throw new Error("The workflow provider differs from your selected account provider.");
          const generated = await provider.generate({
            prompt: block.config.prompt,
            context: context.length === 0 ? [] : [context],
            maxItems: block.config.maxItems,
            signal: input.signal,
            ...(input.modelRoute === undefined ? {} : { modelId: input.modelRoute.modelId }),
          });
          if (
            generated.providerId !== provider.id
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
        try {
          const provider = this.#config.allowServiceModels === false ? (await this.#deps.personalStructuredProviders!(input)).tableProvider : this.#deps.tableProvider;
          if (this.#config.allowServiceModels === false && input.modelRoute && input.modelRoute.providerId !== provider.id) throw new Error("The workflow provider differs from your selected account provider.");
          if (block.config.webSearch && !provider.supportsWebSearch) {
            providerFailure(
              "table_web_search_unavailable",
              "Workflow Table Web search is unavailable for the configured provider.",
              false,
            );
          }
          const generated = closedTableResult(await provider.generate({
            prompt: block.config.prompt,
            context: boundedTableContext(inputValues(input, "context"), 120_000),
            columns: block.config.columns,
            manualRows,
            maxRows: block.config.maxRows,
            webSearch: block.config.webSearch,
            signal: input.signal,
            ...(input.modelRoute === undefined ? {} : { modelId: input.modelRoute.modelId }),
          }), block.config.columns, block.config.maxRows, block.config.webSearch);
          if (generated.providerId !== provider.id) {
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
    if (block.kind === "deep-research") {
      const topic = contextText(inputValues(input, "topic")[0]!).trim().slice(0, 12_000);
      if (topic.length === 0) {
        providerFailure("deep_research_topic_invalid", "Deep Research requires a non-empty topic.", false);
      }
      if (block.config.webSearch && !this.#deps.deepResearchProvider.supportsWebSearch) {
        providerFailure(
          "deep_research_web_search_unavailable",
          "Deep Research Web search is unavailable for the configured provider.",
          false,
        );
      }
      const documents = await this.#deepResearchDocuments(input, topic);
      const plannerModelId = this.#deepResearchModel(block.config.plannerModelId, input);
      const writerModelId = this.#deepResearchModel(block.config.writerModelId, input);
      try {
        const result = closedDeepResearchResult(
          await this.#deps.deepResearchProvider.research({
            topic,
            instructions: block.config.instructions,
            context: boundedDeepResearchContext(inputValues(input, "context"), 120_000),
            documents,
            webSearch: block.config.webSearch,
            documentSearch: block.config.documentSearch,
            allowedDomains: [...block.config.allowedDomains],
            blockedDomains: [...block.config.blockedDomains],
            categories: [...block.config.categories],
            startDate: block.config.startDate,
            endDate: block.config.endDate,
            maxSteps: block.config.maxSteps,
            plannerModelId,
            writerModelId,
            signal: input.signal,
          }),
          this.#deps.deepResearchProvider.id,
          plannerModelId,
          writerModelId,
          block.config,
          documents,
        );
        return output("research", "research-result", result as unknown as WorkflowJsonValue);
      } catch (error) {
        if (error instanceof WorkflowBlockExecutionError) throw error;
        providerFailure(
          "deep_research_provider_failed",
          error instanceof Error ? error.message : "Deep Research provider failed.",
        );
      }
    }
    if (block.kind === "browser") {
      const task = contextText(inputValues(input, "task")[0]!).trim().slice(0, 12_000);
      if (task.length === 0) providerFailure("browser_task_invalid", "Browser requires a non-empty task.", false);
      const modelId = this.#browserModel(block.config.modelId, input);
      const sessionSeed = [input.runId, block.blockId, input.attemptNumber, input.fanoutItemId ?? ""].join("\u0000");
      const sessionId = `browser:${createHash("sha256").update(sessionSeed).digest("hex").slice(0, 40)}`;
      try {
        const result = validateWorkflowBrowserResult(await this.#deps.browserProvider.browse({
          sessionId,
          task,
          instructions: block.config.instructions,
          context: boundedTableContext(inputValues(input, "context"), 120_000),
          startUrl: block.config.startUrl,
          allowedDomains: [...block.config.allowedDomains],
          allowedActions: [...block.config.allowedActions],
          readOnly: block.config.readOnly,
          maxSteps: block.config.maxSteps,
          timeoutMs: block.config.timeoutSeconds * 1_000,
          maxScreenshotBytes: block.config.maxScreenshotBytes,
          maxTotalBytes: block.config.maxTotalBytes,
          modelId,
          signal: input.signal,
        }), {
          providerId: this.#deps.browserProvider.id,
          modelId,
          startUrl: block.config.startUrl,
          readOnly: block.config.readOnly,
          allowedDomains: block.config.allowedDomains,
          allowedActions: block.config.allowedActions,
          maxSteps: block.config.maxSteps,
          maxScreenshotBytes: block.config.maxScreenshotBytes,
          maxTotalBytes: block.config.maxTotalBytes,
        });
        return output("browser", "browser-result", result as unknown as WorkflowJsonValue);
      } catch (error) {
        if (error instanceof WorkflowBlockExecutionError) throw error;
        providerFailure(
          "browser_provider_failed",
          error instanceof Error ? error.message : "Browser provider failed.",
        );
      }
    }
    if (block.kind === "image") return this.#executeImage(input);
    if (block.kind === "prototype" || block.kind === "diagram") {
      const imageInputs = inputValues(input, "instructions").filter(value => value.kind === "image-result");
      const imageRole = block.kind === "diagram" ? "reference" as const : "asset" as const;
      const imageReferences = imageInputs.map(value => { const reference = imageReference(value); return { revisionId: reference.revisionId, name: block.label || "Workflow image", role: imageRole }; });
      const instructions = inputValues(input, "instructions").filter(value => value.kind !== "image-result").map(contextText).join("\n\n");
      const intent = [block.config.intent, instructions].filter((value) => value.length > 0).join("\n\n");
      const response = await this.#deps.workspaceHandler({
        method: "POST",
        path: `/api/projects/${encodeURIComponent(this.#config.projectId)}/generations?boardId=${encodeURIComponent(input.graph.boardId)}`,
        body: {
          idempotencyKey: ["workflow", input.runId, block.blockId, input.fanoutItemId]
            .filter((part) => part !== undefined)
            .join(":"),
          intent,
          ...(imageReferences.length === 0 ? {} : { imageReferences }),
          kind: block.kind === "prototype" ? "web" : "diagram",
          ...(block.kind === "prototype" ? { purpose: block.config.purpose ?? "prototype" } : {}),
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
      const candidate = inputValues(input, "artifact")[0];
      if (candidate?.kind === "image-result") {
        const reference = imageReference(candidate);
        const content = this.#deps.imageAssets === undefined || this.#config.actorId === undefined
          ? undefined
          : await this.#deps.imageAssets.readContent(this.#config.projectId, reference.revisionId, this.#config.actorId);
        if (content === undefined || content.record.artifact.id !== reference.artifactId) {
          providerFailure("artifact_review_failed", "Image revision could not be read for review.", false);
        }
        return output("review", "review-result", {
          passed: true,
          reviewer: "image-structural-review-v1",
          checks: ["image_bytes_readable", "image_recipe_valid", "image_provenance_present"],
          ...reference,
        });
      }
      const artifact = artifactReference(inputValues(input, "artifact")[0]);
      const response = await this.#deps.workspaceHandler({
        method: "GET",
        path: `/api/projects/${encodeURIComponent(this.#config.projectId)}/artifacts/${encodeURIComponent(artifact.artifactId)}/revisions/${encodeURIComponent(artifact.revisionId)}`,
      });
      if (response.statusCode !== 200) {
        providerFailure("artifact_review_failed", "Artifact revision could not be read for review.", false);
      }
      const document = record(record(record(response.body)?.["revision"])?.["document"]);
      if (document?.["kind"] === "poster" || document?.["kind"] === "scene") {
        validateEditableArtifactDocument(document);
        if (!this.#deps.nativeReview) providerFailure("artifact_review_unavailable", "Native structural review is not configured.", false);
        await this.#deps.nativeReview(artifact);
        return output("review", "review-result", { passed: true, reviewer: "native-structural-review-v1",
          checks: ["immutable_revision_readable", "source_digest_valid", "resource_manifest_exact", "resource_bytes_admitted"], visualReview: "not_performed", ...artifact });
      }
      if (document !== undefined && (document["kind"] === "html" || document["kind"] === "ui" || document["kind"] === "diagram" || document["kind"] === "blank")) {
        try {
          validatePrototypeArtifactDocument(document);
        } catch {
          providerFailure("artifact_review_failed", "Artifact revision failed structural validation during review.", false);
        }
        return output("review", "review-result", {
          passed: true,
          reviewer: "structural-review-v1",
          checks: ["artifact_revision_readable", "prototype_document_valid"],
          ...artifact,
        });
      }
      return output("review", "review-result", {
        passed: true,
        reviewer: "structural-review-v1",
        checks: ["artifact_revision_readable"],
        ...artifact,
      });
    }
    if (block.kind !== "export") throw new Error(`Unsupported Workflow block kind: ${(block as { kind: string }).kind}`);
    const rawCandidate = inputValues(input, "artifact")[0];
    const review = record(inputValues(input, "review")[0]?.value);
    if (review?.["passed"] === false) {
      providerFailure("review_rejected_export", "Artifact review did not pass.", false);
    }
    if (rawCandidate?.kind === "image-result") {
      const reference = imageReference(rawCandidate);
      const assets = this.#deps.imageAssets;
      const actorId = this.#config.actorId;
      if (assets === undefined || actorId === undefined) {
        providerFailure("artifact_export_unavailable", "Image asset store is unavailable for export.", false);
      }
      const content = await assets.readContent(this.#config.projectId, reference.revisionId, actorId);
      if (content === undefined || content.record.artifact.id !== reference.artifactId) {
        providerFailure("artifact_export_failed", "Image revision could not be read for export.", false);
      }
      const exportBytes = block.config.format === "png" && content.record.mediaType === "image/svg+xml"
        ? ensureRasterWorkflowImage({ bytes: content.bytes, mediaType: content.record.mediaType, width: content.record.width, height: content.record.height })
        : { bytes: content.bytes, mediaType: content.record.mediaType, width: content.record.width, height: content.record.height };
      const contentHash = sha256(exportBytes.bytes);
      const sourceContentHash = sha256(content.bytes);
      let exportedReference = reference;
      if (exportBytes.mediaType !== content.record.mediaType) {
        const lineageKeyFor = (attemptNumber: number) => [
          input.runId,
          block.blockId,
          attemptNumber,
          input.fanoutItemId ?? "single",
          reference.revisionId,
          exportBytes.mediaType,
        ].join(":");
        let persisted: StoredImageArtifactRevision | undefined;
        for (let attemptNumber = input.attemptNumber; attemptNumber >= 1; attemptNumber -= 1) {
          const recovered = await assets.getRevision(
            this.#config.projectId,
            stableImageId("image-revision", lineageKeyFor(attemptNumber)),
          );
          if (
            recovered !== undefined
            && recovered.mediaType === exportBytes.mediaType
            && recovered.revision.contentHash === contentHash
            && recovered.sizeBytes === exportBytes.bytes.byteLength
          ) {
            persisted = recovered;
            break;
          }
        }
        if (persisted === undefined) {
          const lineageKey = lineageKeyFor(input.attemptNumber);
          const exportArtifactId = stableImageId("image", lineageKey);
          const exportRevisionId = stableImageId("image-revision", lineageKey);
          const createdAt = new Date().toISOString();
          const sourceBlobHash = content.record.revision.outputBlobIds[0] ?? sourceContentHash;
          const recipe: ImageRecipe = {
            kind: "image",
            schemaVersion: 1,
            sourceBlobId: sourceBlobHash,
            steps: [{ type: "replace", replacementBlobId: contentHash }],
          };
          const provenance: Provenance = {
            schemaVersion: 1,
            source: "system",
            providerId: "canvas-image-export",
            modelOrAgentId: "rasterize-v1",
            toolVersions: { "canvas-image-export": "1.0.0" },
            inputRevisionIds: [reference.revisionId],
            safetyResults: [{ checkId: "image-structure", status: "passed" }],
            recipeSchemaVersion: 1,
          };
          const artifact: Artifact = {
            id: exportArtifactId,
            projectId: this.#config.projectId,
            kind: "image",
            currentRevisionId: exportRevisionId,
            createdBy: actorId,
            createdAt,
          };
          const revision: ArtifactRevision = {
            id: exportRevisionId,
            artifactId: exportArtifactId,
            revisionNumber: 1,
            schemaVersion: 1,
            recipe,
            sourceBlobIds: [...new Set([sourceBlobHash, contentHash])],
            outputBlobIds: [contentHash],
            previewBlobIds: [contentHash],
            metadata: {
              sourceArtifactId: reference.artifactId,
              sourceRevisionId: reference.revisionId,
              mediaType: exportBytes.mediaType,
              width: exportBytes.width,
              height: exportBytes.height,
              sizeBytes: exportBytes.bytes.byteLength,
            },
            contentHash,
            provenance,
            createdBy: actorId,
            createdAt,
          };
          persisted = await assets.writeRevision({
            artifact,
            revision,
            actorId,
            idempotencyKey: `workflow-image-export:${lineageKey}`,
            bytes: exportBytes.bytes,
            mediaType: exportBytes.mediaType,
            width: exportBytes.width,
            height: exportBytes.height,
            sizeBytes: exportBytes.bytes.byteLength,
            additionalBlobs: sourceBlobHash === contentHash
              ? []
              : [{ hash: sourceBlobHash, bytes: content.bytes, mediaType: content.record.mediaType }],
          }, input);
        }
        exportedReference = {
          artifactId: persisted.artifact.id,
          revisionId: persisted.revision.id,
        };
      }
      const ext = exportBytes.mediaType === "image/jpeg" ? "jpg" : exportBytes.mediaType === "image/svg+xml" ? "svg" : exportBytes.mediaType.slice("image/".length);
      const url = `/api/projects/${encodeURIComponent(this.#config.projectId)}/image-assets/${encodeURIComponent(exportedReference.revisionId)}/content`;
      return output("export", "export-artifact", {
        schemaVersion: 1,
        ...exportedReference,
        format: ext,
        url,
        downloadUrl: url,
        filename: `image-${exportedReference.revisionId.replaceAll(/[^A-Za-z0-9._-]+/gu, "-").slice(0, 48)}.${ext}`,
        mediaType: exportBytes.mediaType,
        sizeBytes: exportBytes.bytes.byteLength,
        contentHash,
        sourceContentHash,
        builderVersion: "canvas-image-export@1",
        widthPx: exportBytes.width,
        heightPx: exportBytes.height,
      });
    }
    const artifact = artifactReference(rawCandidate);
    const pinned = await this.#deps.workspaceHandler({ method: "GET", path: `/api/projects/${encodeURIComponent(this.#config.projectId)}/artifacts/${encodeURIComponent(artifact.artifactId)}/revisions/${encodeURIComponent(artifact.revisionId)}` });
    const pinnedDocument = record(record(record(pinned.body)?.["revision"])?.["document"]);
    if (pinned.statusCode === 200 && (pinnedDocument?.["kind"] === "poster" || pinnedDocument?.["kind"] === "scene")) {
      validateEditableArtifactDocument(pinnedDocument);
      if (!this.#deps.nativeExport) providerFailure("artifact_export_unavailable", "Native export jobs are not configured.", false);
      return this.#deps.nativeExport(input, artifact, pinnedDocument as unknown as NativeArtifactDocument);
    }
    const suffix = block.config.format === "json" ? "" : `/export.${block.config.format}`;
    const url = `/api/projects/${encodeURIComponent(this.#config.projectId)}/artifacts/${encodeURIComponent(artifact.artifactId)}/revisions/${encodeURIComponent(artifact.revisionId)}${suffix}`;
    const response = await this.#deps.workspaceHandler({ method: "GET", path: url });
    if (response.statusCode !== 200) {
      providerFailure("artifact_export_failed", `Artifact export failed with status ${response.statusCode}.`);
    }
    const pagedUi = block.config.format === "png" || block.config.format === "pdf" || block.config.format === "pptx";
    const sourcePagedUi = block.config.format === "docx" || block.config.format === "xlsx";
    const workbookUi = block.config.format === "xlsx";
    const sizedUi = pagedUi || sourcePagedUi;
    const uiDeliverable = block.config.format === "html"
      || block.config.format === "zip"
      || block.config.format === "pdf"
      || block.config.format === "pptx"
      || block.config.format === "docx"
      || block.config.format === "xlsx"
      || (block.config.format === "png" && response.headers?.["x-canvas-builder-version"] !== undefined);
    if (uiDeliverable) {
      const headers = response.headers ?? {};
      const bytes = Buffer.isBuffer(response.body) ? response.body : undefined;
      const contentHash = headers["x-canvas-content-hash"];
      const sourceContentHash = headers["x-canvas-source-content-hash"];
      const builderVersion = headers["x-canvas-builder-version"];
      const mediaType = headers["content-type"];
      const sizeBytes = Number(headers["x-canvas-size-bytes"]);
      const pageCount = Number(headers["x-canvas-page-count"]);
      const sourcePageCount = Number(headers["x-canvas-source-page-count"]);
      const worksheetCount = Number(headers["x-canvas-worksheet-count"]);
      const widthPx = Number(headers["x-canvas-width-px"]);
      const heightPx = Number(headers["x-canvas-height-px"]);
      const filename = /^\s*(?:inline|attachment); filename="([A-Za-z0-9._-]+)"\s*$/u.exec(headers["content-disposition"] ?? "")?.[1];
      const expectedMediaType = block.config.format === "html"
        ? "text/html; charset=utf-8"
        : block.config.format === "zip"
          ? "application/zip"
          : block.config.format === "png"
            ? "image/png"
            : block.config.format === "pdf"
              ? "application/pdf"
              : block.config.format === "pptx"
                ? "application/vnd.openxmlformats-officedocument.presentationml.presentation"
                : block.config.format === "docx"
                  ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                  : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
      if (
        bytes === undefined
        || !/^sha256:[a-f0-9]{64}$/u.test(contentHash ?? "")
        || sha256(bytes) !== contentHash
        || !/^sha256:[a-f0-9]{64}$/u.test(sourceContentHash ?? "")
        || typeof builderVersion !== "string"
        || builderVersion.length === 0
        || builderVersion.length > 120
        || mediaType !== expectedMediaType
        || !Number.isSafeInteger(sizeBytes)
        || sizeBytes !== bytes.length
        || filename === undefined
        || (pagedUi && (
          !Number.isSafeInteger(pageCount)
          || pageCount < 1
          || pageCount > 12
        ))
        || (sourcePagedUi && (
          !Number.isSafeInteger(sourcePageCount)
          || sourcePageCount < 1
          || sourcePageCount > 12
        ))
        || (workbookUi && (
          !Number.isSafeInteger(worksheetCount)
          || worksheetCount < 1
          || worksheetCount > 16
        ))
        || (sizedUi && (
          !Number.isSafeInteger(widthPx)
          || widthPx < 1
          || widthPx > 16_384
          || !Number.isSafeInteger(heightPx)
          || heightPx < 1
          || heightPx > 65_535
        ))
      ) {
        providerFailure("artifact_export_invalid", "Artifact export metadata or bytes were invalid.", false);
      }
      const previewUrl = `/api/projects/${encodeURIComponent(this.#config.projectId)}/artifacts/${encodeURIComponent(artifact.artifactId)}/revisions/${encodeURIComponent(artifact.revisionId)}/export.html`;
      return output("export", "export-artifact", {
        schemaVersion: 1,
        ...artifact,
        format: block.config.format,
        url,
        previewUrl,
        downloadUrl: url,
        filename,
        mediaType,
        sizeBytes,
        contentHash,
        sourceContentHash: sourceContentHash as string,
        builderVersion,
        ...(pagedUi
          ? { pageCount, widthPx, heightPx }
          : sourcePagedUi
            ? { sourcePageCount, ...(workbookUi ? { worksheetCount } : {}), widthPx, heightPx }
            : {}),
      });
    }
    const jsonBody = record(response.body);
    if (block.config.format === "svg" && typeof jsonBody?.["content"] === "string") {
      const svgText = jsonBody["content"];
      const svgBytes = Buffer.from(svgText, "utf8");
      const contentHash = typeof jsonBody["contentHash"] === "string" ? jsonBody["contentHash"] : sha256(svgBytes);
      const pinnedRev = record(record(pinned.body)?.["revision"]);
      const rawRevHash = typeof pinnedRev?.["contentHash"] === "string" ? pinnedRev["contentHash"] : undefined;
      const sourceContentHash = typeof jsonBody["sourceContentHash"] === "string"
        ? jsonBody["sourceContentHash"]
        : rawRevHash !== undefined ? `sha256:${rawRevHash.replace(/^sha256:/u, "")}` : contentHash;
      const filename = typeof jsonBody["filename"] === "string" ? jsonBody["filename"] : `${artifact.artifactId}.svg`;
      const builderVersion = typeof jsonBody["builderVersion"] === "string" ? jsonBody["builderVersion"] : DIAGRAM_SVG_BUILDER_VERSION;
      const widthPx = typeof jsonBody["widthPx"] === "number" ? jsonBody["widthPx"] : undefined;
      const heightPx = typeof jsonBody["heightPx"] === "number" ? jsonBody["heightPx"] : undefined;
      return output("export", "export-artifact", {
        schemaVersion: 1,
        ...artifact,
        format: "svg",
        url,
        downloadUrl: url,
        filename,
        mediaType: "image/svg+xml",
        sizeBytes: svgBytes.length,
        contentHash,
        sourceContentHash,
        builderVersion,
        ...(widthPx === undefined || heightPx === undefined ? {} : { widthPx, heightPx }),
      });
    }
    if (block.config.format === "png" && typeof jsonBody?.["dataUrl"] === "string" && jsonBody["dataUrl"].startsWith("data:image/png;base64,")) {
      const pngBytes = Buffer.from(jsonBody["dataUrl"].slice("data:image/png;base64,".length), "base64");
      const contentHash = typeof jsonBody["contentHash"] === "string" ? jsonBody["contentHash"] : sha256(pngBytes);
      const pinnedRev = record(record(pinned.body)?.["revision"]);
      const rawRevHash = typeof pinnedRev?.["contentHash"] === "string" ? pinnedRev["contentHash"] : undefined;
      const sourceContentHash = typeof jsonBody["sourceContentHash"] === "string"
        ? jsonBody["sourceContentHash"]
        : rawRevHash !== undefined ? `sha256:${rawRevHash.replace(/^sha256:/u, "")}` : contentHash;
      const filename = typeof jsonBody["filename"] === "string" ? jsonBody["filename"] : `${artifact.artifactId}.png`;
      const builderVersion = typeof jsonBody["builderVersion"] === "string" ? jsonBody["builderVersion"] : "canvas-librsvg-renderer@1";
      const widthPx = typeof jsonBody["widthPx"] === "number" ? jsonBody["widthPx"] : (pngBytes.length >= 24 ? pngBytes.readUInt32BE(16) : undefined);
      const heightPx = typeof jsonBody["heightPx"] === "number" ? jsonBody["heightPx"] : (pngBytes.length >= 24 ? pngBytes.readUInt32BE(20) : undefined);
      return output("export", "export-artifact", {
        schemaVersion: 1,
        ...artifact,
        format: "png",
        url,
        downloadUrl: url,
        filename,
        mediaType: "image/png",
        sizeBytes: pngBytes.length,
        contentHash,
        sourceContentHash,
        builderVersion,
        ...(widthPx === undefined || heightPx === undefined ? {} : { pageCount: 1, widthPx, heightPx }),
      });
    }
    if (block.config.format === "json" && jsonBody !== undefined) {
      const revisionObj = record(jsonBody["revision"]);
      const docObj = record(revisionObj?.["document"]);
      if (docObj !== undefined) {
        const jsonBytes = Buffer.from(JSON.stringify(docObj), "utf8");
        const contentHash = sha256(jsonBytes);
        const rawRevHash = typeof revisionObj?.["contentHash"] === "string" ? revisionObj["contentHash"] : undefined;
        const sourceContentHash = rawRevHash !== undefined ? `sha256:${rawRevHash.replace(/^sha256:/u, "")}` : contentHash;
        const rawName = typeof docObj["name"] === "string" ? docObj["name"] : artifact.artifactId;
        const filename = docObj["kind"] === "diagram"
          ? diagramExportFilename(rawName, "json")
          : `${rawName.toLowerCase().replaceAll(/[^a-z0-9_-]+/gu, "-").replaceAll(/^-+|-+$/gu, "").slice(0, 72) || "artifact"}.json`;
        return output("export", "export-artifact", {
          schemaVersion: 1,
          ...artifact,
          format: "json",
          url,
          downloadUrl: url,
          filename,
          mediaType: "application/json",
          sizeBytes: jsonBytes.length,
          contentHash,
          sourceContentHash,
          builderVersion: DIAGRAM_JSON_BUILDER_VERSION,
        });
      }
    }
    return output("export", "export-artifact", { ...artifact, format: block.config.format, url });
  }
}

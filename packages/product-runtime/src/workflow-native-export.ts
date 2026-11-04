import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { parseNativeExportRequest, type NativeArtifactDocument, type NativeExportJob } from "@societas/editable-artifact-contracts";
import { WorkflowBlockExecutionError, type WorkflowBlockExecutionInput, type WorkflowPortOutput } from "@societas/workflow-graph";

export interface NativeWorkflowExportPorts {
  create(artifactId: string, revisionId: string, request: unknown): Promise<NativeExportJob>;
  get(exportId: string): Promise<NativeExportJob>;
  /** Cancel only when the persisted Workflow is cancelled; lease loss leaves a recoverable job. */
  cancelIfWorkflowCancelled(exportId: string): Promise<void>;
  assertExecution(): Promise<void>;
}
export async function executeNativeWorkflowExport(input: WorkflowBlockExecutionInput, reference: { artifactId: string; revisionId: string }, document: NativeArtifactDocument, ports: NativeWorkflowExportPorts): Promise<WorkflowPortOutput[]> {
  if (input.block.kind !== "export") throw new Error("An Export block is required.");
  const config = input.block.config;
  let options: unknown = config.nativeOptions;
  if (options === undefined) {
    if (document.kind === "poster") options = config.format === "pdf" ? { pageIds: document.content.scene.pageOrder }
      : ["png", "jpeg", "svg"].includes(config.format) ? { pageId: document.content.scene.pageOrder[0] } : {};
    else options = config.format === "png" ? { viewId: "default", width: 1200, height: 900 } : {};
  }
  const key = `workflow-export:${createHash("sha256").update(JSON.stringify([input.runId, input.block.blockId, input.fanoutItemId ?? ""])).digest("hex")}`;
  const request = parseNativeExportRequest({ schemaVersion: 1, idempotencyKey: key, format: config.format, options }, document.kind);
  input.signal.throwIfAborted();
  let job = await ports.create(reference.artifactId, reference.revisionId, { schemaVersion: 1, idempotencyKey: request.idempotencyKey, format: request.format, options: request.options });
  try {
    while (job.status === "queued" || job.status === "running") {
      await delay(200, undefined, { signal: input.signal });
      await ports.assertExecution();
      job = await ports.get(job.exportId);
    }
    input.signal.throwIfAborted(); await ports.assertExecution();
    if (job.status !== "succeeded" || !job.result || !job.downloadUrl) throw new WorkflowBlockExecutionError(job.failure?.code ?? "artifact_export_cancelled", job.failure?.message ?? "The native export was cancelled.", false);
    const { report, ...result } = job.result;
    return [{ portId: "export", context: { kind: "export-artifact", value: { schemaVersion: 1, ...reference, format: job.format, exportId: job.exportId,
      url: job.downloadUrl, downloadUrl: job.downloadUrl, sourceContentHash: job.sourceContentHash, resourceManifestHash: job.resourceManifestHash,
      optionsHash: job.optionsHash, ...result, ...(report === undefined ? {} : { report: { ...report, bounds: report.bounds === null ? null : { ...report.bounds }, uncertifiedNodes: report.uncertifiedNodes.map(node => ({ ...node })), budget: { ...report.budget } } }) } } }];
  } catch (error) {
    await ports.cancelIfWorkflowCancelled(job.exportId);
    throw error;
  }
}

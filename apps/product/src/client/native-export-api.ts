import { canonicalNativeExportJson, NATIVE_EXPORT_MAX_OUTPUT_BYTES, parseNativeExportSelection, parseMeshExportReport, type NativeExportJob, type NativeExportRequest, type NativeExportSelection } from "@societas/editable-artifact-contracts/browser";
import { ProductApiError } from "./product-adapter";

export interface NativeExportSource { projectId: string; artifactId: string; revisionId: string; kind: "poster" | "scene" }
export interface NativeExportApi {
  create(source: NativeExportSource, request: NativeExportRequest, signal: AbortSignal): Promise<NativeExportJob>;
  read(source: NativeExportSource, job: NativeExportJob, signal: AbortSignal): Promise<NativeExportJob>;
  change(source: NativeExportSource, job: NativeExportJob, action: "cancel" | "retry", signal: AbortSignal): Promise<NativeExportJob>;
}
const object = (value: unknown): Record<string, unknown> => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("导出接口返回无效数据。");
  return value as Record<string, unknown>;
};
export function nativeExportDownloadUrl(projectId: string, exportId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/artifact-exports/${encodeURIComponent(exportId)}/download`;
}
/** A response from another source or option set must never appear under the selected placement. */
export function readNativeExportJob(value: unknown, source: NativeExportSource, selection: NativeExportSelection, exportId?: string): NativeExportJob {
  const body = object(value);
  if (body["schemaVersion"] !== 1 || body["projectId"] !== source.projectId || body["artifactId"] !== source.artifactId || body["revisionId"] !== source.revisionId || body["kind"] !== source.kind
    || typeof body["exportId"] !== "string" || !body["exportId"] || body["exportId"].length > 240 || exportId !== undefined && body["exportId"] !== exportId
    || !["queued", "running", "succeeded", "failed", "cancelled"].includes(String(body["status"]))) throw new Error("导出回执与本次固定版本不一致。");
  const actual = parseNativeExportSelection({ kind: body["kind"], format: body["format"], options: body["options"] });
  if (canonicalNativeExportJson(actual) !== canonicalNativeExportJson(selection)) throw new Error("导出回执的格式或参数与请求不一致。");
  for (const field of ["sourceContentHash", "resourceManifestHash", "optionsHash", "createdAt", "updatedAt"]) if (typeof body[field] !== "string" || !body[field]) throw new Error("导出回执缺少来源信息。");
  if (body["status"] === "succeeded") {
    const result = object(body["result"]);
    if (!["filename", "mediaType", "contentHash", "rendererVersion"].every(field => typeof result[field] === "string" && Boolean(result[field])) || !Number.isSafeInteger(result["sizeBytes"]) || Number(result["sizeBytes"]) < 1 || Number(result["sizeBytes"]) > NATIVE_EXPORT_MAX_OUTPUT_BYTES) throw new Error("导出结果元数据无效。");
    if (result["report"] !== undefined) parseMeshExportReport(result["report"], actual.format);
  }
  if (body["failure"] !== undefined) {
    const failure = object(body["failure"]);
    if (typeof failure["code"] !== "string" || typeof failure["message"] !== "string") throw new Error("导出错误信息无效。");
  }
  return { ...body, downloadUrl: nativeExportDownloadUrl(source.projectId, body["exportId"]) } as unknown as NativeExportJob;
}
export function createNativeExportApi(fetcher: typeof fetch = fetch): NativeExportApi {
  const request = async (url: string, init: RequestInit): Promise<unknown> => {
    const response = await fetcher(url, { credentials: "same-origin", ...init });
    const body = await response.json();
    if (!response.ok) {
      const envelope = object(body), error = object(envelope["rejection"] ?? envelope["error"] ?? {});
      throw new ProductApiError(typeof error["message"] === "string" ? error["message"] : `导出请求失败 (${response.status})。`, response.status, typeof error["code"] === "string" ? error["code"] : "native_export_failed");
    }
    return body;
  };
  const base = (source: NativeExportSource, id: string) => `/api/projects/${encodeURIComponent(source.projectId)}/artifact-exports/${encodeURIComponent(id)}`;
  const selection = (job: NativeExportJob) => parseNativeExportSelection({ kind: job.kind, format: job.format, options: job.options });
  return {
    async create(source, input, signal) {
      const selected = parseNativeExportSelection({ kind: source.kind, format: input.format, options: input.options });
      return readNativeExportJob(await request(`/api/projects/${encodeURIComponent(source.projectId)}/artifacts/${encodeURIComponent(source.artifactId)}/revisions/${encodeURIComponent(source.revisionId)}/exports`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input), signal }), source, selected);
    },
    async read(source, job, signal) { return readNativeExportJob(await request(base(source, job.exportId), { signal }), source, selection(job), job.exportId); },
    async change(source, job, action, signal) { return readNativeExportJob(await request(`${base(source, job.exportId)}/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ schemaVersion: 1 }), signal }), source, selection(job), job.exportId); },
  };
}

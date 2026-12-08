import { parseNativeExportRequest, parseNativeExportSelection, type NativeExportJob, type NativeExportRequest, type NativeExportResult } from "@societas/editable-artifact-contracts/browser";
import { readNativeExportJob, type NativeExportSource } from "./native-export-api";

const prefix = "canvas.native-export-recovery.v1:";
export const NATIVE_EXPORT_RECOVERY_MAX_ENTRIES = 40;
export const NATIVE_EXPORT_RECOVERY_MAX_CHARS = 16_384;
export const NATIVE_EXPORT_RECOVERY_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export interface NativeExportReceipt { request: NativeExportRequest; job?: NativeExportJob }
interface StoredReceipt extends NativeExportReceipt { schemaVersion: 1; actorId: string; source: NativeExportSource; savedAt: number }
type RecoveryStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid export receipt.");
  return value as Record<string, unknown>;
};
function identity(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 240 || [...value].some(char => char.charCodeAt(0) < 32)) throw new Error("导出恢复记录缺少有效的账户或资源身份。");
  return value;
}
export function nativeExportRecoveryKey(actorId: string, source: NativeExportSource): string {
  if (source.kind !== "poster" && source.kind !== "scene") throw new Error("Invalid export kind.");
  return prefix + encodeURIComponent(JSON.stringify([actorId, source.projectId, source.artifactId, source.revisionId, source.kind].map(identity)));
}
function normalizedRequest(raw: unknown, source: NativeExportSource): NativeExportRequest {
  const parsed = parseNativeExportRequest(raw, source.kind);
  return { schemaVersion: 1, idempotencyKey: parsed.idempotencyKey, format: parsed.format, options: parsed.options } as NativeExportRequest;
}
/** Copy only protocol fields: never persist an API envelope, document, resource bytes or credentials. */
function normalizedJob(raw: unknown, source: NativeExportSource, request: NativeExportRequest): NativeExportJob {
  const job = readNativeExportJob(raw, source, parseNativeExportSelection({ kind: source.kind, format: request.format, options: request.options }));
  let result: NativeExportResult | undefined;
  if (job.result) {
    result = { filename: job.result.filename, mediaType: job.result.mediaType, contentHash: job.result.contentHash, sizeBytes: job.result.sizeBytes, rendererVersion: job.result.rendererVersion };
    for (const key of ["fontSetHash", "pageCount", "widthPx", "heightPx"] as const) if (job.result[key] !== undefined) Object.assign(result, { [key]: job.result[key] });
  }
  return { schemaVersion: 1, ...source, format: job.format, options: job.options, exportId: job.exportId, status: job.status,
    sourceContentHash: job.sourceContentHash, resourceManifestHash: job.resourceManifestHash, optionsHash: job.optionsHash, createdAt: job.createdAt, updatedAt: job.updatedAt,
    ...(result ? { result } : {}), ...(job.failure ? { failure: { code: job.failure.code, message: job.failure.message } } : {}) } as NativeExportJob;
}
function decode(raw: string, key: string, now: number): StoredReceipt {
  if (raw.length > NATIVE_EXPORT_RECOVERY_MAX_CHARS) throw new Error("Export receipt exceeds its limit.");
  const value = record(JSON.parse(raw)), savedAt = value["savedAt"];
  if (value["schemaVersion"] !== 1 || typeof savedAt !== "number" || !Number.isSafeInteger(savedAt) || savedAt > now + 60_000 || savedAt < now - NATIVE_EXPORT_RECOVERY_MAX_AGE_MS) throw new Error("Export receipt expired.");
  const rawSource = record(value["source"]), kind = rawSource["kind"];
  if (kind !== "poster" && kind !== "scene") throw new Error("Invalid export kind.");
  const source: NativeExportSource = { kind, projectId: identity(rawSource["projectId"]), artifactId: identity(rawSource["artifactId"]), revisionId: identity(rawSource["revisionId"]) };
  const actorId = identity(value["actorId"]);
  if (nativeExportRecoveryKey(actorId, source) !== key) throw new Error("Export receipt belongs to another account or source.");
  const request = normalizedRequest(value["request"], source);
  return { schemaVersion: 1, actorId, source, savedAt, request, ...(value["job"] === undefined ? {} : { job: normalizedJob(value["job"], source, request) }) };
}

export function createNativeExportRecovery(actorId: string, source: NativeExportSource, storage: () => RecoveryStorage = () => globalThis.localStorage, now: () => number = Date.now) {
  const key = nativeExportRecoveryKey(actorId, source);
  return {
    read(): { receipt?: NativeExportReceipt; notice?: string } {
      try {
        const target = storage(), raw = target.getItem(key);
        if (raw === null) return {};
        try { return { receipt: decode(raw, key, now()) }; }
        catch { target.removeItem(key); return { notice: "本机导出记录已过期或无效，未自动提交旧请求。" }; }
      } catch { return { notice: "无法读取本机导出记录；请恢复浏览器存储后重试。" }; }
    },
    write(receipt: NativeExportReceipt, replace = false): void {
      try {
        const target = storage(), request = normalizedRequest(receipt.request, source), savedAt = now();
        const existing = target.getItem(key);
        if (!replace && existing !== null && decode(existing, key, savedAt).request.idempotencyKey !== request.idempotencyKey) throw new Error("A newer export request is active in another window.");
        const value: StoredReceipt = { schemaVersion: 1, actorId, source: { projectId: source.projectId, artifactId: source.artifactId, revisionId: source.revisionId, kind: source.kind }, savedAt, request,
          ...(receipt.job ? { job: normalizedJob(receipt.job, source, request) } : {}) };
        const encoded = JSON.stringify(value);
        if (encoded.length > NATIVE_EXPORT_RECOVERY_MAX_CHARS) throw new Error("Export receipt exceeds its limit.");
        const retained: { key: string; savedAt: number }[] = [];
        const keys = Array.from({ length: target.length }, (_, index) => target.key(index)).filter((item): item is string => item !== null && item.startsWith(prefix) && item !== key);
        for (const item of keys) {
          try { retained.push({ key: item, savedAt: decode(target.getItem(item) ?? "", item, savedAt).savedAt }); }
          catch { target.removeItem(item); }
        }
        retained.sort((a, b) => b.savedAt - a.savedAt);
        for (const item of retained.slice(NATIVE_EXPORT_RECOVERY_MAX_ENTRIES - 1)) target.removeItem(item.key);
        target.setItem(key, encoded);
      } catch { throw new Error("无法保存本机导出恢复记录。请检查浏览器存储，或重新打开此版本以读取其他窗口的导出记录。"); }
    },
  };
}

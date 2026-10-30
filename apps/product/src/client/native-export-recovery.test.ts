import { describe, expect, it } from "vitest";
import type { NativeExportJob, NativeExportRequest } from "@societas/editable-artifact-contracts";
import { createNativeExportRecovery, nativeExportRecoveryKey, NATIVE_EXPORT_RECOVERY_MAX_AGE_MS, NATIVE_EXPORT_RECOVERY_MAX_CHARS, NATIVE_EXPORT_RECOVERY_MAX_ENTRIES } from "./native-export-recovery";

const source = { projectId: "project", artifactId: "scene", revisionId: "r1", kind: "scene" as const };
const request: NativeExportRequest = { schemaVersion: 1, idempotencyKey: "stable-attempt", format: "png", options: { viewId: "default", width: 1200, height: 900 } };
const job = { ...source, ...request, schemaVersion: 1, exportId: "job-1", status: "failed", sourceContentHash: "hash", resourceManifestHash: "manifest", optionsHash: "options", createdAt: "date", updatedAt: "date", failure: { code: "needs_confirmation", message: "Review this export" } } as NativeExportJob;
function memory() {
  const entries = new Map<string, string>();
  return { entries, get length() { return entries.size; }, key: (index: number) => [...entries.keys()][index] ?? null, getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); }, removeItem: (key: string) => { entries.delete(key); } };
}
describe("bounded native export recovery receipts", () => {
  it("retains the request key and terminal failure without persisting unexpected API fields", () => {
    const storage = memory(), recovery = createNativeExportRecovery("alice", source, () => storage, () => 1000);
    recovery.write({ request });
    expect(recovery.read().receipt?.request).toEqual(request);
    const responseWithExtraFields = { ...job, accessToken: "secret", document: { private: true } };
    recovery.write({ request, job: responseWithExtraFields });
    expect(recovery.read().receipt?.job).toMatchObject({ status: "failed", failure: job.failure });
    const raw = storage.getItem(nativeExportRecoveryKey("alice", source))!;
    expect(raw).not.toContain("secret"); expect(raw).not.toContain("document"); expect(raw).not.toContain("accessToken");
    recovery.write({ request, job: { ...job, status: "cancelled" } });
    expect(recovery.read().receipt?.job?.status).toBe("cancelled");
  });
  it("isolates accounts, projects, resources and saved revisions and rejects copied records", () => {
    const storage = memory(), recovery = createNativeExportRecovery("alice", source, () => storage, () => 1000);
    recovery.write({ request, job });
    for (const [actorId, target] of [["bob", source], ["alice", { ...source, projectId: "other" }], ["alice", { ...source, artifactId: "other" }], ["alice", { ...source, revisionId: "r2" }]] as const) {
      expect(createNativeExportRecovery(actorId, target, () => storage, () => 1000).read().receipt).toBeUndefined();
    }
    storage.setItem(nativeExportRecoveryKey("bob", source), storage.getItem(nativeExportRecoveryKey("alice", source))!);
    expect(createNativeExportRecovery("bob", source, () => storage, () => 1000).read()).toMatchObject({ notice: expect.stringContaining("无效") });
    expect(storage.getItem(nativeExportRecoveryKey("bob", source))).toBeNull();
    expect(recovery.read().receipt?.job?.exportId).toBe("job-1");
  });
  it("discards malformed, oversized, expired and mismatched job records without replay", () => {
    const storage = memory(), key = nativeExportRecoveryKey("alice", source), recovery = createNativeExportRecovery("alice", source, () => storage, () => 1000);
    recovery.write({ request, job }); const valid = storage.getItem(key)!;
    const expired = JSON.stringify({ ...JSON.parse(valid), savedAt: 1000 - NATIVE_EXPORT_RECOVERY_MAX_AGE_MS - 1 });
    const mismatch = JSON.stringify({ ...JSON.parse(valid), job: { ...job, revisionId: "r2" } });
    for (const raw of ["broken-json", "x".repeat(NATIVE_EXPORT_RECOVERY_MAX_CHARS + 1), expired, mismatch, JSON.stringify({ ...JSON.parse(valid), schemaVersion: 2 })]) {
      storage.setItem(key, raw); expect(recovery.read().receipt).toBeUndefined(); expect(storage.getItem(key)).toBeNull();
    }
  });
  it("bounds storage and prevents a delayed response overwriting a newer request", () => {
    const storage = memory();
    for (let index = 0; index <= NATIVE_EXPORT_RECOVERY_MAX_ENTRIES; index++) createNativeExportRecovery("alice", { ...source, revisionId: `r${index}` }, () => storage, () => 1000 + index).write({ request });
    expect(storage.length).toBe(NATIVE_EXPORT_RECOVERY_MAX_ENTRIES);
    expect(storage.getItem(nativeExportRecoveryKey("alice", { ...source, revisionId: "r0" }))).toBeNull();
    const recovery = createNativeExportRecovery("alice", source, () => storage, () => 2000);
    recovery.write({ request: { ...request, idempotencyKey: "newer-attempt" } }, true);
    expect(() => recovery.write({ request, job })).toThrow("其他窗口");
    expect(recovery.read().receipt?.request.idempotencyKey).toBe("newer-attempt");
  });
  it("surfaces unavailable browser storage before submission", () => {
    const recovery = createNativeExportRecovery("alice", source, () => { throw new Error("Storage denied"); });
    expect(recovery.read().notice).toContain("无法读取");
    expect(() => recovery.write({ request })).toThrow("无法保存");
  });
});

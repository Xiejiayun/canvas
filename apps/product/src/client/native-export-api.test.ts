import { describe, expect, it } from "vitest";
import { createNativeExportApi, readNativeExportJob } from "./native-export-api";

const source = { projectId: "project", artifactId: "scene", revisionId: "saved-r1", kind: "scene" as const };
const selection = { kind: "scene" as const, format: "png" as const, options: { viewId: "default", width: 1600, height: 1200 } };
const job = { ...selection, ...source, schemaVersion: 1, exportId: "job-1", status: "queued", sourceContentHash: "hash", resourceManifestHash: "manifest", optionsHash: "options", createdAt: "date", updatedAt: "date" };
describe("fixed revision export receipts", () => {
  it("rejects mismatched sources, options and job identities", () => {
    expect(() => readNativeExportJob({ ...job, revisionId: "head-r2" }, source, selection)).toThrow("固定版本");
    expect(() => readNativeExportJob({ ...job, projectId: "other" }, source, selection)).toThrow("固定版本");
    expect(() => readNativeExportJob({ ...job, options: { ...selection.options, viewId: "unsaved-camera" } }, source, selection)).toThrow("参数");
    expect(() => readNativeExportJob(job, source, selection, "another-job")).toThrow("固定版本");
    expect(readNativeExportJob({ ...job, downloadUrl: "https://attacker.example/file" }, source, selection).downloadUrl).toBe("/api/projects/project/artifact-exports/job-1/download");
  });
  it("surfaces boundary rejection codes without a silent fallback", async () => {
    const api = createNativeExportApi(async () => Response.json({ rejection: { code: "needs_confirmation", message: "Review the resource limit" } }, { status: 409 }));
    await expect(api.create(source, { schemaVersion: 1, idempotencyKey: "same-attempt", format: "png", options: selection.options }, new AbortController().signal)).rejects.toMatchObject({ code: "needs_confirmation", message: "Review the resource limit" });
  });
});

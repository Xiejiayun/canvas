import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { HarnessConfig } from "./harness.ts";

const evidenceRoot = fileURLToPath(new URL("../../output/a26-acceptance/", import.meta.url));

export interface RestartContext {
  config: HarnessConfig;
  runId: string;
  artifactId: string;
  revisionId: string;
  directory: string;
  baselinePath: string;
}

export interface RestartBaseline {
  schema: "a26-acceptance/restart-baseline@2";
  runId: string;
  frozenAt: string;
  target: string;
  ids: { projectId: string; artifactId: string; revisionId: string };
  workspace: { hash: string };
  revision: { revisionStatus: "kept"; documentHash: string };
}

export function restartContext(env: NodeJS.ProcessEnv = process.env): RestartContext {
  const required = (name: string): string => {
    const value = env[name];
    if (!value || value.trim() !== value) throw new Error(`${name} must be explicitly set without surrounding whitespace`);
    return value;
  };
  const runId = required("A26_RESTART_RUN_ID");
  // Keep each run inside the ignored output root, including on Windows.
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(runId) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(runId)) {
    throw new Error("A26_RESTART_RUN_ID must be a non-reserved identifier of 1-80 letters, digits, underscores or hyphens");
  }
  const target = new URL(required("A26_BASE_URL"));
  if (!["http:", "https:"].includes(target.protocol) || target.username || target.password || target.pathname !== "/" || target.search || target.hash) {
    throw new Error("A26_BASE_URL must be an HTTP(S) origin without credentials, path, query or fragment");
  }
  const requestTimeoutMs = Number(env.A26_TIMEOUT_MS ?? 120_000);
  if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs <= 0) throw new Error("A26_TIMEOUT_MS must be a positive integer");
  const directory = join(evidenceRoot, runId);
  return {
    config: { baseUrl: target.origin, projectId: required("A26_PROJECT_ID"), requestTimeoutMs },
    runId,
    artifactId: required("A26_ARTIFACT_ID"),
    revisionId: required("A26_REVISION_ID"),
    directory,
    baselinePath: join(directory, "restart-baseline.json"),
  };
}

export function evidenceHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value ?? null)).digest("hex");
}

export function workspaceContainsRevision(workspace: unknown, context: RestartContext): boolean {
  const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
  if (!record(workspace) || workspace.projectId !== context.config.projectId
    || !record(workspace.board) || !record(workspace.board.elements)) return false;
  return Object.values(workspace.board.elements).some(element => record(element)
    && element.artifactId === context.artifactId && element.artifactRevisionId === context.revisionId);
}

export function createRestartBaseline(context: RestartContext, workspace: unknown, document: unknown): RestartBaseline {
  return {
    schema: "a26-acceptance/restart-baseline@2",
    runId: context.runId,
    frozenAt: new Date().toISOString(),
    target: context.config.baseUrl,
    ids: { projectId: context.config.projectId, artifactId: context.artifactId, revisionId: context.revisionId },
    workspace: { hash: evidenceHash(workspace) },
    revision: { revisionStatus: "kept", documentHash: evidenceHash(document) },
  };
}

export async function writeRestartBaseline(context: RestartContext, baseline: RestartBaseline): Promise<void> {
  await mkdir(dirname(context.baselinePath), { recursive: true });
  // A reused run ID must never replace the pre-restart reference with post-restart state.
  await writeFile(context.baselinePath, JSON.stringify(baseline, null, 2), { encoding: "utf8", flag: "wx" });
}

export async function readRestartBaseline(context: RestartContext): Promise<RestartBaseline> {
  const baseline = JSON.parse(await readFile(context.baselinePath, "utf8")) as Partial<RestartBaseline> | null;
  if (!baseline || baseline.schema !== "a26-acceptance/restart-baseline@2"
    || baseline.runId !== context.runId || baseline.target !== context.config.baseUrl
    || baseline.ids?.projectId !== context.config.projectId
    || baseline.ids?.artifactId !== context.artifactId || baseline.ids?.revisionId !== context.revisionId
    || typeof baseline.frozenAt !== "string" || !Number.isFinite(Date.parse(baseline.frozenAt))
    || !/^[a-f0-9]{64}$/.test(baseline.workspace?.hash ?? "")
    || baseline.revision?.revisionStatus !== "kept"
    || !/^[a-f0-9]{64}$/.test(baseline.revision?.documentHash ?? "")) {
    throw new Error("Restart baseline does not match this run, target, project, artifact and revision, or is invalid; create a fresh run");
  }
  return baseline as RestartBaseline;
}

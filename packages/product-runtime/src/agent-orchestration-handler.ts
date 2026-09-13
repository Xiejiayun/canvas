import type { DurableTaskAttempt } from "@societas/agent-lifecycle";
import type { BlobStorePort } from "@societas/blob-store-contracts";
import type { StoredAgentOrchestrationRun } from "@societas/persistence-postgres";

export interface AgentOrchestrationReadPort {
  getRun(projectId: string, runId: string): Promise<StoredAgentOrchestrationRun | undefined>;
  listTaskRuns(projectId: string, boardId: string, taskId: string): Promise<StoredAgentOrchestrationRun[]>;
}

export interface AgentOrchestrationTaskPort {
  getCurrentTaskAttempt(taskId: string): Promise<DurableTaskAttempt | undefined>;
}

export interface AgentOrchestrationHandlerConfig {
  projectId: string;
  boardId: string;
  callerActorId: string;
  agentActorId: string;
  authorizeBoard(boardId: string): boolean;
  now(): string;
}

interface RawRequest {
  method: string;
  path: string;
}

type HandlerResponse = { statusCode: number; body: unknown };

function rejection(statusCode: number, code: string, message: string): HandlerResponse {
  return { statusCode, body: { rejection: { code, message } } };
}

function request(raw: unknown): RawRequest | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  if (Reflect.ownKeys(value).some((key) => key !== "method" && key !== "path")) return undefined;
  return typeof value["method"] === "string" && typeof value["path"] === "string"
    ? { method: value["method"], path: value["path"] }
    : undefined;
}

function decode(value: string): string | undefined {
  try {
    const decoded = decodeURIComponent(value);
    return decoded.length === 0 ? undefined : decoded;
  } catch {
    return undefined;
  }
}

type Route =
  | { kind: "list"; boardId: string; taskId: string }
  | { kind: "run"; boardId: string; taskId: string; runId: string }
  | { kind: "artifact"; boardId: string; taskId: string; runId: string; artifactRef: string };

function route(path: string): Route | undefined {
  const pathname = path.split("?", 1)[0] ?? "";
  const match = /^\/api\/boards\/([^/]+)\/agent-tasks\/([^/]+)\/orchestration-runs(?:\/([^/]+)(?:\/artifacts\/([^/]+))?)?$/u.exec(pathname);
  if (match === null) return undefined;
  const boardId = decode(match[1]!);
  const taskId = decode(match[2]!);
  const runId = match[3] === undefined ? undefined : decode(match[3]);
  const artifactRef = match[4] === undefined ? undefined : decode(match[4]);
  if (boardId === undefined || taskId === undefined) return undefined;
  if (match[3] === undefined) return { kind: "list", boardId, taskId };
  if (runId === undefined) return undefined;
  return match[4] === undefined
    ? { kind: "run", boardId, taskId, runId }
    : artifactRef === undefined ? undefined : { kind: "artifact", boardId, taskId, runId, artifactRef };
}

export function createAgentOrchestrationHandler(
  store: AgentOrchestrationReadPort,
  tasks: AgentOrchestrationTaskPort,
  blobs: Pick<BlobStorePort, "read">,
  config: AgentOrchestrationHandlerConfig,
) {
  return async (raw: unknown): Promise<HandlerResponse> => {
    const decodedRequest = request(raw);
    if (decodedRequest === undefined) return rejection(400, "invalid_request", "Agent orchestration request is invalid");
    if (decodedRequest.method !== "GET") return rejection(405, "method_not_allowed", "Agent orchestration routes are read-only");
    const decodedRoute = route(decodedRequest.path);
    if (decodedRoute === undefined) return rejection(404, "route_not_found", "Agent orchestration route was not found");
    if (!config.authorizeBoard(decodedRoute.boardId) || decodedRoute.boardId !== config.boardId) {
      return rejection(404, "agent_task_not_found", "Agent task was not found");
    }
    const taskAttempt = await tasks.getCurrentTaskAttempt(decodedRoute.taskId);
    const task = taskAttempt?.task.task;
    if (
      task === undefined
      || task.projectId !== config.projectId
      || task.boardId !== decodedRoute.boardId
      || task.actorId !== config.agentActorId
      || (task.requestedByActorId !== undefined && task.requestedByActorId !== config.callerActorId && task.visibility !== "shared")
    ) return rejection(404, "agent_task_not_found", "Agent task was not found");

    if (decodedRoute.kind === "list") {
      return {
        statusCode: 200,
        body: {
          runs: await store.listTaskRuns(config.projectId, decodedRoute.boardId, decodedRoute.taskId),
        },
      };
    }
    const run = await store.getRun(config.projectId, decodedRoute.runId);
    if (run === undefined || run.boardId !== decodedRoute.boardId || run.taskId !== decodedRoute.taskId) {
      return rejection(404, "agent_run_not_found", "Agent orchestration Run was not found");
    }
    if (decodedRoute.kind === "run") return { statusCode: 200, body: { run } };

    const artifact = run.observation.intermediateArtifacts.find((candidate) => candidate.artifactRef === decodedRoute.artifactRef);
    if (artifact === undefined) return rejection(404, "agent_artifact_not_found", "Agent intermediate artifact was not found");
    const blob = await blobs.read({
      access: { actorId: config.callerActorId, projectId: config.projectId, capabilities: ["read"] },
      hash: artifact.contentHash,
      expectedClass: "derived",
      expectedScope: {
        class: "derived",
        revisionId: artifact.artifactRef,
        attemptId: artifact.attemptId,
        outputKind: "agent_node_output",
      },
      expectedMediaType: "application/json",
      maxSizeBytes: 256 * 1024,
      readAt: config.now(),
    });
    if (blob === undefined) return rejection(404, "agent_artifact_not_found", "Agent intermediate artifact content was not found");
    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder().decode(blob.bytes));
    } catch {
      return rejection(500, "agent_artifact_corrupt", "Agent intermediate artifact content is corrupt");
    }
    return { statusCode: 200, body: { artifact, payload } };
  };
}

import { projectPresenceFromOutbox, type PresenceProjectionResult } from "@societas/presence-projection";

import { decodePresenceRequest } from "./decode.js";
import {
  encodePresenceJob,
  encodePresenceJobs,
  encodePresenceNotFound,
  encodePresenceTransportError,
} from "./encode.js";
import { PresenceTransportRejected } from "./errors.js";
import type {
  DecodedPresenceRequest,
  PresenceTransportPorts,
  PresenceTransportResponse,
} from "./types.js";

export async function handlePresenceRequest(
  raw: unknown,
  ports: PresenceTransportPorts,
): Promise<PresenceTransportResponse> {
  let request: DecodedPresenceRequest;
  try {
    request = decodePresenceRequest(raw);
  } catch (error: unknown) {
    if (error instanceof PresenceTransportRejected) {
      return encodePresenceTransportError(error);
    }
    throw error;
  }

  const events = await ports.port.listOutboxEventsAfter();
  const boardEvents = events.filter((event) => event.boardId === request.boardId);
  const { readModel } = await projectPresenceFromOutbox(boardEvents);

  if (request.kind === "listActiveJobs") {
    return encodePresenceJobs(readModel.listActiveJobs());
  }
  if (request.kind === "listJobsForMember") {
    return encodePresenceJobs(readModel.listJobsForMember(request.memberId));
  }
  const job = readModel.getJobPresence(request.jobId);
  return job === undefined
    ? encodePresenceNotFound(request.jobId)
    : encodePresenceJob(job);
}

export function createPresenceRequestHandler(ports: PresenceTransportPorts) {
  const projections = new Map<string, PresenceProjectionResult>();
  let afterSequence = -1;
  let refreshing: Promise<void> | undefined;

  const refresh = async (): Promise<void> => {
    if (refreshing !== undefined) return refreshing;
    refreshing = (async () => {
      const events = await ports.port.listOutboxEventsAfter(afterSequence);
      if (events.length === 0) return;
      const byBoard = new Map<string, typeof events>();
      for (const event of events) {
        afterSequence = Math.max(afterSequence, event.sequence);
        if (event.boardId === undefined) continue;
        const boardEvents = byBoard.get(event.boardId) ?? [];
        boardEvents.push(event);
        byBoard.set(event.boardId, boardEvents);
      }
      for (const [boardId, boardEvents] of byBoard) {
        projections.set(boardId, await projectPresenceFromOutbox(boardEvents, {
          ...(projections.has(boardId) ? { previous: projections.get(boardId)! } : {}),
        }));
      }
    })().finally(() => {
      refreshing = undefined;
    });
    return refreshing;
  };

  return async (raw: unknown): Promise<PresenceTransportResponse> => {
    let request: DecodedPresenceRequest;
    try {
      request = decodePresenceRequest(raw);
    } catch (error: unknown) {
      if (error instanceof PresenceTransportRejected) return encodePresenceTransportError(error);
      throw error;
    }
    await refresh();
    let projection = projections.get(request.boardId);
    if (projection === undefined) {
      projection = await projectPresenceFromOutbox([]);
      projections.set(request.boardId, projection);
    }
    const { readModel } = projection;
    if (request.kind === "listActiveJobs") return encodePresenceJobs(readModel.listActiveJobs());
    if (request.kind === "listJobsForMember") return encodePresenceJobs(readModel.listJobsForMember(request.memberId));
    const job = readModel.getJobPresence(request.jobId);
    return job === undefined ? encodePresenceNotFound(request.jobId) : encodePresenceJob(job);
  };
}

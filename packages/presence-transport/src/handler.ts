import { projectPresenceFromOutbox } from "@societas/presence-projection";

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

  const events = await ports.port.listPendingOutboxEvents();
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

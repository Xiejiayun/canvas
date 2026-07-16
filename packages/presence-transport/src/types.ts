import type { PersistencePort } from "@societas/persistence-ports";
import type { JobPresence } from "@societas/presence-projection";

export type DecodedPresenceRequest =
  | { kind: "listActiveJobs"; boardId: string }
  | { kind: "getJobPresence"; boardId: string; jobId: string }
  | { kind: "listJobsForMember"; boardId: string; memberId: string };

export interface PresenceTransportPorts {
  port: Pick<PersistencePort, "listPendingOutboxEvents">;
}

export interface PresenceNotFoundRejection {
  code: "presence_not_found";
  message: string;
  detail: { jobId: string };
}

export interface PresenceTransportErrorBody {
  code: "invalid_request";
  message: string;
  detail: Record<string, unknown>;
}

export interface PresenceJobsResponse {
  statusCode: 200;
  body: { jobs: JobPresence[] };
}

export interface PresenceJobResponse {
  statusCode: 200;
  body: { job: JobPresence };
}

export interface PresenceNotFoundResponse {
  statusCode: 404;
  body: { rejection: PresenceNotFoundRejection };
}

export interface InvalidPresenceRequestResponse {
  statusCode: 400;
  body: { rejection: PresenceTransportErrorBody };
}

export type PresenceTransportResponse =
  | PresenceJobsResponse
  | PresenceJobResponse
  | PresenceNotFoundResponse
  | InvalidPresenceRequestResponse;

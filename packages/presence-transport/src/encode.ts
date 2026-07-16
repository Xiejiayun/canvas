import type { JobPresence } from "@societas/presence-projection";

import { PresenceTransportRejected } from "./errors.js";
import type {
  InvalidPresenceRequestResponse,
  PresenceJobResponse,
  PresenceJobsResponse,
  PresenceNotFoundResponse,
} from "./types.js";

function coarsePresence(presence: JobPresence): JobPresence {
  return {
    jobId: presence.jobId,
    memberId: presence.memberId,
    type: presence.type,
    status: presence.status,
    updatedAt: presence.updatedAt,
  };
}

export function encodePresenceJobs(
  jobs: readonly JobPresence[],
): PresenceJobsResponse {
  return {
    statusCode: 200,
    body: { jobs: jobs.map(coarsePresence) },
  };
}

export function encodePresenceJob(job: JobPresence): PresenceJobResponse {
  return {
    statusCode: 200,
    body: { job: coarsePresence(job) },
  };
}

export function encodePresenceNotFound(
  jobId: string,
): PresenceNotFoundResponse {
  return {
    statusCode: 404,
    body: {
      rejection: {
        code: "presence_not_found",
        message: "job presence was not found",
        detail: { jobId },
      },
    },
  };
}

export function encodePresenceTransportError(
  error: PresenceTransportRejected,
): InvalidPresenceRequestResponse {
  const rejection = error.rejection;
  return {
    statusCode: 400,
    body: {
      rejection: {
        code: rejection.code,
        message: rejection.message,
        detail: { path: rejection.path, ...(rejection.detail ?? {}) },
      },
    },
  };
}

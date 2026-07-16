import { rejectPresenceTransport } from "./errors.js";
import type { DecodedPresenceRequest } from "./types.js";

const REQUEST_KEYS = new Set(["method", "path"]);
const REQUIRED_KEYS = ["method", "path"] as const;
const ACTIVE_JOBS_PATH = /^\/api\/boards\/([^/]+)\/presence\/jobs$/;
const JOB_PATH = /^\/api\/boards\/([^/]+)\/presence\/jobs\/([^/]+)$/;
const MEMBER_PATH =
  /^\/api\/boards\/([^/]+)\/presence\/members\/([^/]+)$/;

type RecordValue = Record<string, unknown>;

function requestRecord(raw: unknown): RecordValue {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    rejectPresenceTransport("request envelope must be an object", "$");
  }
  return raw as RecordValue;
}

export function decodePresenceRequest(raw: unknown): DecodedPresenceRequest {
  const request = requestRecord(raw);
  for (const key of REQUIRED_KEYS) {
    if (!(key in request)) {
      rejectPresenceTransport("field is required", `$.${key}`);
    }
  }
  for (const key of Object.keys(request)) {
    if (!REQUEST_KEYS.has(key)) {
      rejectPresenceTransport(
        "field is not part of the GET request envelope",
        `$.${key}`,
      );
    }
  }
  if (typeof request["method"] !== "string") {
    rejectPresenceTransport("method must be a string", "$.method");
  }
  if (request["method"] !== "GET") {
    rejectPresenceTransport("method must be GET", "$.method");
  }
  if (typeof request["path"] !== "string") {
    rejectPresenceTransport("path must be a string", "$.path");
  }

  const activeJobs = ACTIVE_JOBS_PATH.exec(request["path"]);
  if (activeJobs !== null) {
    return { kind: "listActiveJobs", boardId: activeJobs[1] as string };
  }
  const job = JOB_PATH.exec(request["path"]);
  if (job !== null) {
    return {
      kind: "getJobPresence",
      boardId: job[1] as string,
      jobId: job[2] as string,
    };
  }
  const member = MEMBER_PATH.exec(request["path"]);
  if (member !== null) {
    return {
      kind: "listJobsForMember",
      boardId: member[1] as string,
      memberId: member[2] as string,
    };
  }
  rejectPresenceTransport(
    "path must match a supported board presence route",
    "$.path",
  );
}

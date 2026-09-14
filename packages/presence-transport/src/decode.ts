import { rejectPresenceTransport } from "./errors.js";
import type { DecodedPresenceRequest } from "./types.js";

const REQUEST_KEYS = new Set(["method", "path"]);
const REQUIRED_KEYS = ["method", "path"] as const;
const ACTIVE_JOBS_PATH = /^\/api\/boards\/([^/]+)\/presence\/jobs$/;
const JOB_PATH = /^\/api\/boards\/([^/]+)\/presence\/jobs\/([^/]+)$/;
const MEMBER_PATH =
  /^\/api\/boards\/([^/]+)\/presence\/members\/([^/]+)$/;

type RecordValue = Record<string, unknown>;

function routeSegment(value: string): string {
  try {
    const decoded = decodeURIComponent(value);
    if (decoded.length === 0 || decoded.includes("/")) throw new Error("invalid route segment");
    return decoded;
  } catch {
    rejectPresenceTransport("route segment must be valid percent-encoded text", "$.path");
  }
}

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
    return { kind: "listActiveJobs", boardId: routeSegment(activeJobs[1]!) };
  }
  const job = JOB_PATH.exec(request["path"]);
  if (job !== null) {
    return {
      kind: "getJobPresence",
      boardId: routeSegment(job[1]!),
      jobId: routeSegment(job[2]!),
    };
  }
  const member = MEMBER_PATH.exec(request["path"]);
  if (member !== null) {
    return {
      kind: "listJobsForMember",
      boardId: routeSegment(member[1]!),
      memberId: routeSegment(member[2]!),
    };
  }
  rejectPresenceTransport(
    "path must match a supported board presence route",
    "$.path",
  );
}

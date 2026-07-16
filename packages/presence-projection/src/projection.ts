import type { OutboxEvent } from "@societas/persistence-ports";

import { rejectPresenceProjection } from "./errors.js";
import {
  AGENT_JOB_PRESENCE_CHANGED,
  type JobPresence,
  type JobPresenceStatus,
  type PresenceProjectionResult,
  type PresenceReadModel,
  type ProjectPresenceOptions,
} from "./types.js";

type RecordValue = Record<string, unknown>;

interface PresenceEntry {
  presence: JobPresence;
  sequence: number;
}

interface ProjectionState {
  jobs: Map<string, PresenceEntry>;
  projectedEventIds: string[];
  projectedEventIdSet: Set<string>;
  projectedSequences: Set<number>;
}

interface PresenceEvent {
  eventId: string;
  sequence: number;
  presence: JobPresence;
}

const EVENT_KEYS = new Set([
  "eventId",
  "sequence",
  "eventType",
  "tenantId",
  "projectId",
  "boardId",
  "actorId",
  "correlationId",
  "causationId",
  "payload",
  "createdAt",
  "publishedAt",
]);

const PAYLOAD_KEYS = new Set(["jobId", "memberId", "type", "status"]);
const STATUSES = new Set<JobPresenceStatus>([
  "queued",
  "running",
  "done",
  "failed",
]);
const STATE_BY_READ_MODEL = new WeakMap<PresenceReadModel, ProjectionState>();

function recordAt(value: unknown, path: string): RecordValue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    rejectPresenceProjection("invalid_type", "must be an object", path);
  }
  return value as RecordValue;
}

function noExtraKeys(
  value: RecordValue,
  allowed: ReadonlySet<string>,
  path: string,
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      rejectPresenceProjection(
        "forbidden_field",
        "field is not part of the presence projection contract",
        `${path}.${key}`,
      );
    }
  }
}

function stringAt(value: RecordValue, key: string, path: string): string {
  const fieldPath = `${path}.${key}`;
  if (!(key in value)) {
    rejectPresenceProjection("missing_required_field", "field is required", fieldPath);
  }
  const field = value[key];
  if (typeof field !== "string") {
    rejectPresenceProjection("invalid_type", "must be a string", fieldPath);
  }
  if (field === "") {
    rejectPresenceProjection("invalid_value", "must be non-empty", fieldPath);
  }
  return field;
}

function optionalStringAt(value: RecordValue, key: string, path: string): void {
  if (!(key in value)) return;
  stringAt(value, key, path);
}

function safeIntegerAt(value: RecordValue, key: string, path: string): number {
  const fieldPath = `${path}.${key}`;
  if (!(key in value)) {
    rejectPresenceProjection("missing_required_field", "field is required", fieldPath);
  }
  const field = value[key];
  if (typeof field !== "number") {
    rejectPresenceProjection("invalid_type", "must be a number", fieldPath);
  }
  if (!Number.isSafeInteger(field) || field < 0) {
    rejectPresenceProjection(
      "invalid_value",
      "must be a safe integer >= 0",
      fieldPath,
    );
  }
  return field;
}

function statusAt(value: RecordValue, path: string): JobPresenceStatus {
  const status = stringAt(value, "status", path);
  if (!STATUSES.has(status as JobPresenceStatus)) {
    rejectPresenceProjection(
      "unsupported_value",
      "must be queued, running, done, or failed",
      `${path}.status`,
    );
  }
  return status as JobPresenceStatus;
}

function presenceEventAt(value: unknown, index: number): PresenceEvent | undefined {
  const path = `$[${index}]`;
  const event = recordAt(value, path);
  noExtraKeys(event, EVENT_KEYS, path);
  const eventId = stringAt(event, "eventId", path);
  const sequence = safeIntegerAt(event, "sequence", path);
  const eventType = stringAt(event, "eventType", path);
  if (eventType !== AGENT_JOB_PRESENCE_CHANGED) return undefined;

  stringAt(event, "tenantId", path);
  stringAt(event, "projectId", path);
  optionalStringAt(event, "boardId", path);
  stringAt(event, "actorId", path);
  stringAt(event, "correlationId", path);
  stringAt(event, "causationId", path);
  optionalStringAt(event, "publishedAt", path);
  const createdAt = stringAt(event, "createdAt", path);

  const payloadPath = `${path}.payload`;
  const payload = recordAt(event["payload"], payloadPath);
  noExtraKeys(payload, PAYLOAD_KEYS, payloadPath);
  return {
    eventId,
    sequence,
    presence: Object.freeze({
      jobId: stringAt(payload, "jobId", payloadPath),
      memberId: stringAt(payload, "memberId", payloadPath),
      type: stringAt(payload, "type", payloadPath),
      status: statusAt(payload, payloadPath),
      updatedAt: createdAt,
    }),
  };
}

function clonePresence(presence: JobPresence): JobPresence {
  return Object.freeze({ ...presence });
}

function cloneState(state: ProjectionState): ProjectionState {
  return {
    jobs: new Map(
      [...state.jobs].map(([jobId, entry]) => [
        jobId,
        { presence: clonePresence(entry.presence), sequence: entry.sequence },
      ]),
    ),
    projectedEventIds: [...state.projectedEventIds],
    projectedEventIdSet: new Set(state.projectedEventIdSet),
    projectedSequences: new Set(state.projectedSequences),
  };
}

function initialState(options?: ProjectPresenceOptions): ProjectionState {
  if (options?.previous === undefined) {
    return {
      jobs: new Map(),
      projectedEventIds: [],
      projectedEventIdSet: new Set(),
      projectedSequences: new Set(),
    };
  }
  const state = STATE_BY_READ_MODEL.get(options.previous.readModel);
  if (state === undefined) {
    rejectPresenceProjection(
      "invalid_value",
      "previous result must come from projectPresenceFromOutbox",
      "$.options.previous.readModel",
    );
  }
  return cloneState(state);
}

function sortedEntries(state: ProjectionState): PresenceEntry[] {
  return [...state.jobs.values()].sort(
    (left, right) =>
      left.sequence - right.sequence ||
      left.presence.jobId.localeCompare(right.presence.jobId),
  );
}

function createReadModel(state: ProjectionState): PresenceReadModel {
  const readModel: PresenceReadModel = Object.freeze({
    getJobPresence(jobId: string): JobPresence | undefined {
      const entry = state.jobs.get(jobId);
      return entry === undefined ? undefined : clonePresence(entry.presence);
    },
    listActiveJobs(): readonly JobPresence[] {
      return Object.freeze(
        sortedEntries(state)
          .filter(({ presence }) =>
            presence.status === "queued" || presence.status === "running",
          )
          .map(({ presence }) => clonePresence(presence)),
      );
    },
    listJobsForMember(memberId: string): readonly JobPresence[] {
      return Object.freeze(
        sortedEntries(state)
          .filter(({ presence }) => presence.memberId === memberId)
          .map(({ presence }) => clonePresence(presence)),
      );
    },
  });
  STATE_BY_READ_MODEL.set(readModel, cloneState(state));
  return readModel;
}

export async function projectPresenceFromOutbox(
  events: readonly OutboxEvent[] | unknown,
  options?: ProjectPresenceOptions,
): Promise<PresenceProjectionResult> {
  if (!Array.isArray(events)) {
    rejectPresenceProjection("invalid_type", "must be an array", "$");
  }
  const state = initialState(options);
  const accepted: PresenceEvent[] = [];
  const batchEventIds = new Set<string>();
  const batchSequences = new Set<number>();

  for (const [index, value] of events.entries()) {
    const event = presenceEventAt(value, index);
    if (event === undefined) continue;
    if (state.projectedEventIdSet.has(event.eventId) || batchEventIds.has(event.eventId)) {
      continue;
    }
    if (
      state.projectedSequences.has(event.sequence) ||
      batchSequences.has(event.sequence)
    ) {
      rejectPresenceProjection(
        "invalid_value",
        "outbox sequence must be unique",
        `$[${index}].sequence`,
      );
    }
    batchEventIds.add(event.eventId);
    batchSequences.add(event.sequence);
    accepted.push(event);
  }

  accepted.sort((left, right) => left.sequence - right.sequence);
  for (const event of accepted) {
    const current = state.jobs.get(event.presence.jobId);
    if (current !== undefined && event.sequence <= current.sequence) continue;
    state.jobs.set(event.presence.jobId, {
      presence: clonePresence(event.presence),
      sequence: event.sequence,
    });
    state.projectedEventIds.push(event.eventId);
    state.projectedEventIdSet.add(event.eventId);
    state.projectedSequences.add(event.sequence);
  }

  const readModel = createReadModel(state);
  return Object.freeze({
    readModel,
    projectedEventIds: Object.freeze([...state.projectedEventIds]),
  });
}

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
  readonly presence: JobPresence;
  readonly sequence: number;
}

interface MemberNode {
  readonly parent: MemberNode | undefined;
  readonly uncompactedSteps: number;
  readonly localEntries: ReadonlyMap<string, PresenceEntry>;
  flattened?: Map<string, PresenceEntry>;
}

interface ProjectionNode {
  readonly parent: ProjectionNode | undefined;
  readonly uncompactedSteps: number;
  readonly maxSequence: number;
  readonly localJobs: ReadonlyMap<string, PresenceEntry>;
  readonly activeJobs: Map<string, PresenceEntry>;
  readonly memberNodes: Map<string, MemberNode>;
  readonly localEventIds: readonly string[];
  readonly localEventIdSet: ReadonlySet<string> | undefined;
  readonly localSingleEventId: string | undefined;
  readonly localSequences: ReadonlySet<number> | undefined;
  readonly localSingleSequence: number | undefined;
  flattenedJobs?: Map<string, PresenceEntry>;
  flattenedEventIds?: readonly string[];
  flattenedEventIdSet?: Set<string>;
  flattenedSequences?: Set<number>;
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
const STATE_BY_READ_MODEL = new WeakMap<PresenceReadModel, ProjectionNode>();
const COMPACT_DEPTH = 32;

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
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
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
  if (!(key in value)) {
    rejectPresenceProjection("missing_required_field", "field is required", `${path}.${key}`);
  }
  const field = value[key];
  if (typeof field !== "string") {
    rejectPresenceProjection("invalid_type", "must be a string", `${path}.${key}`);
  }
  if (field === "") {
    rejectPresenceProjection("invalid_value", "must be non-empty", `${path}.${key}`);
  }
  return field;
}

function optionalStringAt(value: RecordValue, key: string, path: string): void {
  if (!(key in value)) return;
  stringAt(value, key, path);
}

function safeIntegerAt(value: RecordValue, key: string, path: string): number {
  if (!(key in value)) {
    rejectPresenceProjection("missing_required_field", "field is required", `${path}.${key}`);
  }
  const field = value[key];
  if (typeof field !== "number") {
    rejectPresenceProjection("invalid_type", "must be a number", `${path}.${key}`);
  }
  if (!Number.isSafeInteger(field) || field < 0) {
    rejectPresenceProjection(
      "invalid_value",
      "must be a safe integer >= 0",
      `${path}.${key}`,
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
    presence: {
      jobId: stringAt(payload, "jobId", payloadPath),
      memberId: stringAt(payload, "memberId", payloadPath),
      type: stringAt(payload, "type", payloadPath),
      status: statusAt(payload, payloadPath),
      updatedAt: createdAt,
    },
  };
}

function clonePresence(presence: JobPresence): JobPresence {
  return Object.freeze({
    jobId: presence.jobId,
    memberId: presence.memberId,
    type: presence.type,
    status: presence.status,
    updatedAt: presence.updatedAt,
  });
}

function isActiveStatus(status: JobPresenceStatus): boolean {
  return status === "queued" || status === "running";
}

function getJobInLineage(node: ProjectionNode | undefined, jobId: string): PresenceEntry | undefined {
  let cursor = node;
  while (cursor !== undefined) {
    if (cursor.flattenedJobs !== undefined) {
      return cursor.flattenedJobs.get(jobId);
    }
    const local = cursor.localJobs.get(jobId);
    if (local !== undefined) return local;
    cursor = cursor.parent;
  }
  return undefined;
}

function hasEventIdInLineage(node: ProjectionNode | undefined, eventId: string): boolean {
  let cursor = node;
  while (cursor !== undefined) {
    if (cursor.flattenedEventIdSet !== undefined) {
      return cursor.flattenedEventIdSet.has(eventId);
    }
    if (cursor.localSingleEventId !== undefined) {
      if (cursor.localSingleEventId === eventId) return true;
    } else if (cursor.localEventIdSet?.has(eventId) === true) {
      return true;
    }
    cursor = cursor.parent;
  }
  return false;
}

function hasSequenceInLineage(node: ProjectionNode | undefined, sequence: number): boolean {
  if (node !== undefined && sequence > node.maxSequence) return false;
  let cursor = node;
  while (cursor !== undefined) {
    if (sequence > cursor.maxSequence) return false;
    if (cursor.flattenedSequences !== undefined) {
      return cursor.flattenedSequences.has(sequence);
    }
    if (cursor.localSingleSequence !== undefined) {
      if (cursor.localSingleSequence === sequence) return true;
    } else if (cursor.localSequences?.has(sequence) === true) {
      return true;
    }
    cursor = cursor.parent;
  }
  return false;
}

function materializeMemberMap(memberNode: MemberNode): Map<string, PresenceEntry> {
  if (memberNode.flattened !== undefined) return memberNode.flattened;
  const chain: MemberNode[] = [];
  let cursor: MemberNode | undefined = memberNode;
  let base: ReadonlyMap<string, PresenceEntry> | undefined;
  while (cursor !== undefined) {
    if (cursor.flattened !== undefined) {
      base = cursor.flattened;
      break;
    }
    chain.push(cursor);
    cursor = cursor.parent;
  }
  const merged = base === undefined ? new Map<string, PresenceEntry>() : new Map(base);
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    for (const [jobId, entry] of chain[i]!.localEntries) {
      if (entry.sequence < 0) merged.delete(jobId);
      else merged.set(jobId, entry);
    }
  }
  memberNode.flattened = merged;
  return merged;
}

function materializeEventIds(node: ProjectionNode): readonly string[] {
  if (node.flattenedEventIds !== undefined) return node.flattenedEventIds;
  if (node.parent === undefined) {
    const frozen = Object.freeze([...node.localEventIds]);
    node.flattenedEventIds = frozen;
    return frozen;
  }
  const chain: ProjectionNode[] = [];
  let cursor: ProjectionNode | undefined = node;
  let baseIds: readonly string[] = [];
  while (cursor !== undefined) {
    if (cursor.flattenedEventIds !== undefined) {
      baseIds = cursor.flattenedEventIds;
      break;
    }
    chain.push(cursor);
    cursor = cursor.parent;
  }
  let totalLen = baseIds.length;
  for (let i = 0; i < chain.length; i += 1) {
    totalLen += chain[i]!.localEventIds.length;
  }
  const out = new Array<string>(totalLen);
  let pos = 0;
  for (let i = 0; i < baseIds.length; i += 1) out[pos++] = baseIds[i]!;
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const seg = chain[i]!.localEventIds;
    for (let j = 0; j < seg.length; j += 1) out[pos++] = seg[j]!;
  }
  const frozen = Object.freeze(out);
  node.flattenedEventIds = frozen;
  return frozen;
}

function compactLineage(node: ProjectionNode): void {
  if (node.flattenedJobs !== undefined) return;
  const chain: ProjectionNode[] = [];
  let cursor: ProjectionNode | undefined = node;
  let baseJobs: ReadonlyMap<string, PresenceEntry> | undefined;
  let baseSeqs: ReadonlySet<number> | undefined;
  while (cursor !== undefined) {
    if (cursor.flattenedJobs !== undefined) {
      baseJobs = cursor.flattenedJobs;
      baseSeqs = cursor.flattenedSequences;
      break;
    }
    chain.push(cursor);
    cursor = cursor.parent;
  }
  const jobs = baseJobs === undefined ? new Map<string, PresenceEntry>() : new Map(baseJobs);
  const seqs = baseSeqs === undefined ? new Set<number>() : new Set(baseSeqs);
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const seg = chain[i]!;
    for (const [k, v] of seg.localJobs) jobs.set(k, v);
    if (seg.localSingleSequence !== undefined) {
      seqs.add(seg.localSingleSequence);
    } else if (seg.localSequences !== undefined) {
      for (const s of seg.localSequences) seqs.add(s);
    }
  }
  const ids = materializeEventIds(node);
  node.flattenedJobs = jobs;
  node.flattenedEventIdSet = new Set(ids);
  node.flattenedSequences = seqs;
}

function compareEntries(left: PresenceEntry, right: PresenceEntry): number {
  return (
    left.sequence - right.sequence ||
    (left.presence.jobId < right.presence.jobId
      ? -1
      : left.presence.jobId > right.presence.jobId
        ? 1
        : 0)
  );
}

const EMPTY_FROZEN_JOBS: readonly JobPresence[] = Object.freeze([]);

function createReadModel(state: ProjectionNode): PresenceReadModel {
  const readModel: PresenceReadModel = Object.freeze({
    getJobPresence(jobId: string): JobPresence | undefined {
      const entry = getJobInLineage(state, jobId);
      return entry === undefined ? undefined : clonePresence(entry.presence);
    },
    listActiveJobs(): readonly JobPresence[] {
      const sz = state.activeJobs.size;
      if (sz === 0) return EMPTY_FROZEN_JOBS;
      if (sz === 1) {
        const only = state.activeJobs.values().next().value!;
        return Object.freeze([clonePresence(only.presence)]);
      }
      const entries = [...state.activeJobs.values()].sort(compareEntries);
      return Object.freeze(entries.map(({ presence }) => clonePresence(presence)));
    },
    listJobsForMember(memberId: string): readonly JobPresence[] {
      const mNode = state.memberNodes.get(memberId);
      if (mNode === undefined) return EMPTY_FROZEN_JOBS;
      const byMember = materializeMemberMap(mNode);
      const sz = byMember.size;
      if (sz === 0) return EMPTY_FROZEN_JOBS;
      if (sz === 1) {
        const only = byMember.values().next().value!;
        return Object.freeze([clonePresence(only.presence)]);
      }
      const entries = [...byMember.values()].sort(compareEntries);
      return Object.freeze(entries.map(({ presence }) => clonePresence(presence)));
    },
  });
  STATE_BY_READ_MODEL.set(readModel, state);
  return readModel;
}

const EMPTY_RESULT: PresenceProjectionResult = (() => {
  const emptyNode: ProjectionNode = {
    parent: undefined,
    uncompactedSteps: 0,
    maxSequence: -1,
    localJobs: new Map(),
    activeJobs: new Map(),
    memberNodes: new Map(),
    localEventIds: [],
    localEventIdSet: undefined,
    localSingleEventId: undefined,
    localSequences: undefined,
    localSingleSequence: undefined,
    flattenedJobs: new Map(),
    flattenedEventIds: Object.freeze([]),
    flattenedEventIdSet: new Set(),
    flattenedSequences: new Set(),
  };
  const readModel = createReadModel(emptyNode);
  return Object.freeze({
    readModel,
    projectedEventIds: emptyNode.flattenedEventIds!,
  });
})();

export async function projectPresenceFromOutbox(
  events: readonly OutboxEvent[] | unknown,
  options?: ProjectPresenceOptions,
): Promise<PresenceProjectionResult> {
  if (!Array.isArray(events)) {
    rejectPresenceProjection("invalid_type", "must be an array", "$");
  }
  let baseNode: ProjectionNode | undefined;
  if (options?.previous !== undefined) {
    baseNode = STATE_BY_READ_MODEL.get(options.previous.readModel);
    if (baseNode === undefined) {
      rejectPresenceProjection(
        "invalid_value",
        "previous result must come from projectPresenceFromOutbox",
        "$.options.previous.readModel",
      );
    }
  } else if (events.length === 0) {
    return EMPTY_RESULT;
  }

  const accepted: PresenceEvent[] = [];
  const batchEventIds = events.length > 1 ? new Set<string>() : undefined;
  const batchSequences = events.length > 1 ? new Set<number>() : undefined;
  let singleEventId: string | undefined;
  let singleSequence: number | undefined;

  for (let index = 0; index < events.length; index += 1) {
    const event = presenceEventAt(events[index], index);
    if (event === undefined) continue;
    if (
      hasEventIdInLineage(baseNode, event.eventId) ||
      singleEventId === event.eventId ||
      batchEventIds?.has(event.eventId) === true
    ) {
      continue;
    }
    if (
      hasSequenceInLineage(baseNode, event.sequence) ||
      singleSequence === event.sequence ||
      batchSequences?.has(event.sequence) === true
    ) {
      rejectPresenceProjection(
        "invalid_value",
        "outbox sequence must be unique",
        `$[${index}].sequence`,
      );
    }
    if (batchEventIds !== undefined) {
      batchEventIds.add(event.eventId);
      batchSequences!.add(event.sequence);
    } else {
      singleEventId = event.eventId;
      singleSequence = event.sequence;
    }
    accepted.push(event);
  }

  if (accepted.length > 1) {
    accepted.sort((left, right) => left.sequence - right.sequence);
  }

  const advancing: PresenceEvent[] = [];
  const simulatedSeqByJob = accepted.length > 1 ? new Map<string, number>() : undefined;
  for (let i = 0; i < accepted.length; i += 1) {
    const ev = accepted[i]!;
    const currentSeq =
      simulatedSeqByJob?.get(ev.presence.jobId) ??
      getJobInLineage(baseNode, ev.presence.jobId)?.sequence;
    if (currentSeq !== undefined && ev.sequence <= currentSeq) continue;
    simulatedSeqByJob?.set(ev.presence.jobId, ev.sequence);
    advancing.push(ev);
  }

  if (advancing.length === 0) {
    if (baseNode === undefined) return EMPTY_RESULT;
    const readModel = createReadModel(baseNode);
    return Object.freeze({
      readModel,
      get projectedEventIds(): readonly string[] {
        return materializeEventIds(baseNode);
      },
    });
  }

  const localJobs = new Map<string, PresenceEntry>();
  const nextActiveJobs = baseNode === undefined ? new Map<string, PresenceEntry>() : new Map(baseNode.activeJobs);
  const nextMemberNodes = baseNode === undefined ? new Map<string, MemberNode>() : new Map(baseNode.memberNodes);
  const memberDeltas = new Map<string, Map<string, PresenceEntry>>();
  const TOMBSTONE_ENTRY: PresenceEntry = {
    presence: Object.freeze({ jobId: "", memberId: "", type: "", status: "done", updatedAt: "" }),
    sequence: -1,
  };

  const localEventIds: string[] = new Array<string>(advancing.length);
  const isSingle = advancing.length === 1;
  const localEventIdSet = isSingle ? undefined : new Set<string>();
  const localSequences = isSingle ? undefined : new Set<number>();
  let maxSeq = baseNode === undefined ? -1 : baseNode.maxSequence;

  for (let i = 0; i < advancing.length; i += 1) {
    const event = advancing[i]!;
    const { jobId, memberId, status } = event.presence;
    if (event.sequence > maxSeq) maxSeq = event.sequence;
    const previousEntry = localJobs.get(jobId) ?? getJobInLineage(baseNode, jobId);
    const entry: PresenceEntry = {
      presence: event.presence,
      sequence: event.sequence,
    };
    localJobs.set(jobId, entry);

    if (isActiveStatus(status)) {
      nextActiveJobs.set(jobId, entry);
    } else {
      nextActiveJobs.delete(jobId);
    }

    if (previousEntry !== undefined && previousEntry.presence.memberId !== memberId) {
      const oldMemberId = previousEntry.presence.memberId;
      let oldDelta = memberDeltas.get(oldMemberId);
      if (oldDelta === undefined) {
        oldDelta = new Map<string, PresenceEntry>();
        memberDeltas.set(oldMemberId, oldDelta);
      }
      oldDelta.set(jobId, TOMBSTONE_ENTRY);
    }

    let delta = memberDeltas.get(memberId);
    if (delta === undefined) {
      delta = new Map<string, PresenceEntry>();
      memberDeltas.set(memberId, delta);
    }
    delta.set(jobId, entry);

    localEventIds[i] = event.eventId;
    if (!isSingle) {
      localEventIdSet!.add(event.eventId);
      localSequences!.add(event.sequence);
    }
  }

  for (const [memberId, delta] of memberDeltas) {
    const prevMemberNode = nextMemberNodes.get(memberId);
    const mSteps = (prevMemberNode === undefined || prevMemberNode.flattened !== undefined ? 0 : prevMemberNode.uncompactedSteps) + 1;
    const mNode: MemberNode = {
      parent: prevMemberNode,
      uncompactedSteps: mSteps >= COMPACT_DEPTH ? 0 : mSteps,
      localEntries: delta,
    };
    if (mSteps >= COMPACT_DEPTH) {
      materializeMemberMap(mNode);
    }
    nextMemberNodes.set(memberId, mNode);
  }

  const stepsSinceCompact = (baseNode === undefined || baseNode.flattenedJobs !== undefined ? 0 : baseNode.uncompactedSteps) + 1;
  const shouldCompact = stepsSinceCompact >= COMPACT_DEPTH;
  const nextNode: ProjectionNode = {
    parent: baseNode,
    uncompactedSteps: shouldCompact ? 0 : stepsSinceCompact,
    maxSequence: maxSeq,
    localJobs,
    activeJobs: nextActiveJobs,
    memberNodes: nextMemberNodes,
    localEventIds,
    localEventIdSet,
    localSingleEventId: isSingle ? advancing[0]!.eventId : undefined,
    localSequences,
    localSingleSequence: isSingle ? advancing[0]!.sequence : undefined,
  };
  if (shouldCompact) {
    compactLineage(nextNode);
  }

  const readModel = createReadModel(nextNode);
  return Object.freeze({
    readModel,
    get projectedEventIds(): readonly string[] {
      return materializeEventIds(nextNode);
    },
  });
}

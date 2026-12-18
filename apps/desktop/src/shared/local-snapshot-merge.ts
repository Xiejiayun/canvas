interface Snapshot { projectId: string; prototypes: unknown[]; conversations: unknown[]; frames?: unknown[]; [key: string]: unknown }

const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("The local Canvas contains an invalid saved object.");
  return value as Record<string, unknown>;
};

function normalizeJsonNumber(n: number): number {
  return Number.isFinite(n) ? (n === 0 ? 0 : n) : NaN;
}

function jsonEquivalent(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }
  if (typeof left === "number" && typeof right === "number") {
    const a = normalizeJsonNumber(left);
    const b = normalizeJsonNumber(right);
    // In JSON.stringify, NaN, Infinity, and -Infinity all serialize to "null"
    if (Number.isNaN(a) && Number.isNaN(b)) return true;
    return a === b;
  }
  if (typeof left === "number" && !Number.isFinite(left) && right === null) return true;
  if (typeof right === "number" && !Number.isFinite(right) && left === null) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") {
    return false;
  }
  const leftIsArray = Array.isArray(left);
  const rightIsArray = Array.isArray(right);
  if (leftIsArray || rightIsArray) {
    if (!leftIsArray || !rightIsArray || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
      // In JSON.stringify([undefined]), undefined serializes as "null" inside arrays
      const a = left[i] === undefined ? null : left[i];
      const b = right[i] === undefined ? null : right[i];
      if (!jsonEquivalent(a, b)) return false;
    }
    return true;
  }
  const leftObj = left as Record<string, unknown>;
  const rightObj = right as Record<string, unknown>;
  for (const key in leftObj) {
    if (!Object.hasOwn(leftObj, key)) continue;
    const lv = leftObj[key];
    if (!Object.hasOwn(rightObj, key)) {
      return false;
    }
    if (!jsonEquivalent(lv, rightObj[key])) return false;
  }
  for (const key in rightObj) {
    if (!Object.hasOwn(rightObj, key)) continue;
    if (!Object.hasOwn(leftObj, key)) return false;
  }
  return true;
}

const same = jsonEquivalent;
/** JSON object property order does not represent a local edit. */
export const localSnapshotEquals = same;
export class LocalSnapshotConflict extends Error {
  constructor(readonly field: string) { super(`画布在另一处发生了相同内容的修改（${field}）。当前修改仍保留，请先处理冲突；没有覆盖已保存内容。`); }
}

function value(base: unknown, local: unknown, remote: unknown, path: string): unknown {
  if (same(base, local)) return remote;
  if (same(base, remote) || same(local, remote)) return local;
  throw new LocalSnapshotConflict(path);
}

function fields(base: Record<string, unknown>, local: Record<string, unknown>, remote: Record<string, unknown>, path: string): Record<string, unknown> {
  if (same(base, local)) return remote;
  if (same(base, remote) || same(local, remote)) return local;
  const out: Record<string, unknown> = {};
  const visited = new Set<string>();
  const mergeKey = (key: string) => {
    if (visited.has(key)) return;
    visited.add(key);
    const merged = value(base[key], local[key], remote[key], `${path}.${key}`);
    if (merged !== undefined) out[key] = merged;
  };
  for (const key in base) if (Object.hasOwn(base, key)) mergeKey(key);
  for (const key in local) if (Object.hasOwn(local, key)) mergeKey(key);
  for (const key in remote) if (Object.hasOwn(remote, key)) mergeKey(key);
  return out;
}

function stringArraysIdentical(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function collection(base: unknown[], local: unknown[], remote: unknown[], path: string): unknown[] {
  const entries = (items: unknown[]) => {
    const result = new Map<string, Record<string, unknown>>();
    for (let i = 0; i < items.length; i += 1) {
      const entry = object(items[i]), id = entry["id"];
      if (typeof id !== "string" || !id || result.has(id)) throw new Error(`The local Canvas has an invalid or repeated identity in ${path}.`);
      result.set(id, entry);
    }
    return result;
  };
  const before = entries(base), ours = entries(local), theirs = entries(remote), merged = new Map<string, unknown>();
  const allIds = new Set<string>();
  for (const id of before.keys()) allIds.add(id);
  for (const id of ours.keys()) allIds.add(id);
  for (const id of theirs.keys()) allIds.add(id);

  for (const id of allIds) {
    const b = before.get(id), l = ours.get(id), r = theirs.get(id);
    const item = b !== undefined && l !== undefined && r !== undefined ? fields(b, l, r, `${path}.${id}`) : value(b, l, r, `${path}.${id}`);
    if (item !== undefined) merged.set(id, item);
  }
  // Additions from another window are independent of this window's ordering.
  // Conflicting reorder operations remain explicit rather than choosing a winner.
  const order = (source: Map<string, unknown>) => {
    const out: string[] = [];
    for (const id of source.keys()) {
      if (before.has(id) && ours.has(id) && theirs.has(id)) out.push(id);
    }
    return out;
  };
  const baseOrder = order(before), localOrder = order(ours), remoteOrder = order(theirs);
  const changedHere = !stringArraysIdentical(baseOrder, localOrder), changedThere = !stringArraysIdentical(baseOrder, remoteOrder);
  if (changedHere && changedThere && !stringArraysIdentical(localOrder, remoteOrder)) throw new LocalSnapshotConflict(`${path}.order`);
  const primary = changedHere ? ours : theirs, secondary = changedHere ? theirs : ours;
  const out: unknown[] = [];
  const emitted = new Set<string>();
  for (const id of primary.keys()) {
    emitted.add(id);
    if (merged.has(id)) out.push(merged.get(id));
  }
  for (const id of secondary.keys()) {
    if (emitted.has(id)) continue;
    emitted.add(id);
    if (merged.has(id)) out.push(merged.get(id));
  }
  return out;
}

const COLLECTIONS = new Set(["prototypes", "conversations", "frames"]);

/** Apply only changes since this renderer's last submitted snapshot. The server
 * invokes this under its write lock, preserving disjoint results from other windows. */
export function mergeLocalSnapshots<T extends { projectId: string; prototypes: unknown[]; conversations: unknown[]; frames?: unknown[] }>(baseInput: T, localInput: T, remoteInput: T): T {
  const base = baseInput as unknown as Snapshot, local = localInput as unknown as Snapshot, remote = remoteInput as unknown as Snapshot;
  if (base.projectId !== local.projectId || base.projectId !== remote.projectId) throw new Error("A local Canvas cannot change its project identity.");
  const result: Record<string, unknown> = {};
  const allKeys = new Set<string>();
  for (const key in base) if (Object.hasOwn(base, key)) allKeys.add(key);
  for (const key in local) if (Object.hasOwn(local, key)) allKeys.add(key);
  for (const key in remote) if (Object.hasOwn(remote, key)) allKeys.add(key);

  for (const key of allKeys) {
    if (COLLECTIONS.has(key)) {
      const b = base[key] ?? [], l = local[key] ?? [], r = remote[key] ?? [];
      if (!Array.isArray(b) || !Array.isArray(l) || !Array.isArray(r)) throw new Error(`Invalid local Canvas ${key}.`);
      result[key] = collection(b, l, r, key);
    } else if (key === "boardRevision" && typeof local[key] === "number" && typeof remote[key] === "number") result[key] = Math.max(local[key], remote[key]);
    else {
      const merged = value(base[key], local[key], remote[key], key);
      if (merged !== undefined) result[key] = merged;
    }
  }
  return result as T;
}

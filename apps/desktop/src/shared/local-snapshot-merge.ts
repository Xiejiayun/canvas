interface Snapshot { projectId: string; prototypes: unknown[]; conversations: unknown[]; frames?: unknown[]; [key: string]: unknown }
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("The local Canvas contains an invalid saved object.");
  return value as Record<string, unknown>;
};
function canonical(value: unknown): string | undefined {
  if (value === undefined || value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
}
const same = (left: unknown, right: unknown) => canonical(left) === canonical(right);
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
function fields(base: Record<string, unknown>, local: Record<string, unknown>, remote: Record<string, unknown>, path: string) {
  return Object.fromEntries([...new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)])].flatMap(key => {
    const merged = value(base[key], local[key], remote[key], `${path}.${key}`);
    return merged === undefined ? [] : [[key, merged]];
  }));
}
function collection(base: unknown[], local: unknown[], remote: unknown[], path: string): unknown[] {
  const entries = (items: unknown[]) => {
    const result = new Map<string, Record<string, unknown>>();
    for (const item of items) {
      const entry = object(item), id = entry["id"];
      if (typeof id !== "string" || !id || result.has(id)) throw new Error(`The local Canvas has an invalid or repeated identity in ${path}.`);
      result.set(id, entry);
    }
    return result;
  };
  const before = entries(base), ours = entries(local), theirs = entries(remote), merged = new Map<string, unknown>();
  for (const id of new Set([...before.keys(), ...ours.keys(), ...theirs.keys()])) {
    const b = before.get(id), l = ours.get(id), r = theirs.get(id);
    const item = b !== undefined && l !== undefined && r !== undefined ? fields(b, l, r, `${path}.${id}`) : value(b, l, r, `${path}.${id}`);
    if (item !== undefined) merged.set(id, item);
  }
  // Additions from another window are independent of this window's ordering.
  // Conflicting reorder operations remain explicit rather than choosing a winner.
  const order = (source: Map<string, unknown>) => [...source.keys()].filter(id => before.has(id) && ours.has(id) && theirs.has(id));
  const baseOrder = order(before), localOrder = order(ours), remoteOrder = order(theirs);
  const changedHere = !same(baseOrder, localOrder), changedThere = !same(baseOrder, remoteOrder);
  if (changedHere && changedThere && !same(localOrder, remoteOrder)) throw new LocalSnapshotConflict(`${path}.order`);
  const primary = changedHere ? ours : theirs, secondary = changedHere ? theirs : ours;
  return [...new Set([...primary.keys(), ...secondary.keys()])].flatMap(id => merged.has(id) ? [merged.get(id)] : []);
}

/** Apply only changes since this renderer's last submitted snapshot. The server
 * invokes this under its write lock, preserving disjoint results from other windows. */
export function mergeLocalSnapshots<T extends { projectId: string; prototypes: unknown[]; conversations: unknown[]; frames?: unknown[] }>(baseInput: T, localInput: T, remoteInput: T): T {
  const base = baseInput as unknown as Snapshot, local = localInput as unknown as Snapshot, remote = remoteInput as unknown as Snapshot;
  if (base.projectId !== local.projectId || base.projectId !== remote.projectId) throw new Error("A local Canvas cannot change its project identity.");
  const collections = new Set(["prototypes", "conversations", "frames"]);
  const result: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)])) {
    if (collections.has(key)) {
      const b = base[key] ?? [], l = local[key] ?? [], r = remote[key] ?? [];
      if (!Array.isArray(b) || !Array.isArray(l) || !Array.isArray(r)) throw new Error(`Invalid local Canvas ${key}.`);
      result[key] = collection(b, l, r, key);
    } else if (key === "boardRevision" && typeof local[key] === "number" && typeof remote[key] === "number") result[key] = Math.max(local[key], remote[key]);
    else {
      const merged = value(base[key], local[key], remote[key], key);
      if (merged !== undefined) result[key] = merged;
    }
  }
  return structuredClone(result) as T;
}

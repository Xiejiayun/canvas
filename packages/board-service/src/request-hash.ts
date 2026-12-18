import { createHash } from "node:crypto";

import type { BoardCommand } from "@societas/board-schema";

const BOARD_COMMAND_HASH_VERSION = "board-command:v2";

function sortKeysRecursive(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    let mutated: unknown[] | undefined;
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      const sorted = sortKeysRecursive(item);
      if (mutated !== undefined) {
        mutated[i] = sorted;
      } else if (sorted !== item) {
        mutated = value.slice(0, i);
        mutated.length = value.length;
        mutated[i] = sorted;
      }
    }
    if (mutated !== undefined) return mutated;
    return value;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  const len = keys.length;
  if (len === 0) return record;
  let alreadySorted = true;
  let hasUndefined = false;
  for (let i = 0; i < len; i++) {
    const k = keys[i]!;
    if (record[k] === undefined) hasUndefined = true;
    if (i > 0 && keys[i - 1]! > k) alreadySorted = false;
  }
  if (!alreadySorted) {
    keys.sort();
  }
  // If keys are already in sorted order and have no undefined, check if any child needs sorting!
  // Wait: in V8, numeric-index-like string keys ("0", "1", "2", ..., "10") enumerate in ascending integer order
  // ("0", "1", "2", "10"), whereas lexicographical `.sort()` puts "10" BEFORE "2"!
  // Our `alreadySorted` check `keys[i - 1]! > k` uses UTF-16 lexicographical `>`, so `"2" > "10"` is TRUE,
  // meaning `alreadySorted` is FALSE whenever integer-index order differs from lexicographical order!
  if (alreadySorted && !hasUndefined) {
    let childChanged = false;
    let cloneObj: Record<string, unknown> | undefined;
    for (let i = 0; i < len; i++) {
      const k = keys[i]!;
      const v = record[k];
      const sv = sortKeysRecursive(v);
      if (cloneObj !== undefined) {
        cloneObj[k] = sv;
      } else if (sv !== v) {
        childChanged = true;
        cloneObj = {};
        for (let j = 0; j < i; j++) {
          const pk = keys[j]!;
          cloneObj[pk] = record[pk];
        }
        cloneObj[k] = sv;
      }
    }
    return childChanged ? cloneObj! : record;
  }

  // Build object with non-numeric keys in exact sorted order.
  // Note: if any key is an array-index integer string (e.g. "0", "10"), V8 `JSON.stringify`
  // ALWAYS serializes array-index properties first in numeric order (ECMA-262 OwnPropertyKeys)!
  // Check whether `keys` contains >= 2 keys where any key is a canonical uint32 index!
  for (let i = 0; i < len; i++) {
    const k = keys[i]!;
    const c0 = k.charCodeAt(0);
    if (c0 >= 48 && c0 <= 57) {
      // Fall back to explicit string builder when numeric keys exist so "10" sorts before "2"!
      return undefined as unknown;
    }
  }
  const out: Record<string, unknown> = {};
  for (let i = 0; i < len; i++) {
    const k = keys[i]!;
    const v = record[k];
    if (v !== undefined) {
      out[k] = sortKeysRecursive(v);
    }
  }
  return out;
}

function canonicalJsonFallback(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const parts = new Array<string>(value.length);
    for (let i = 0; i < value.length; i++) {
      const entry = value[i];
      parts[i] = entry === undefined ? "null" : canonicalJsonFallback(entry);
    }
    return `[${parts.join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).filter((k) => record[k] !== undefined).sort();
  const parts = new Array<string>(keys.length);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]!;
    parts[i] = `${JSON.stringify(k)}:${canonicalJsonFallback(record[k])}`;
  }
  return `{${parts.join(",")}}`;
}

function tryFastCanonicalStringify(value: unknown): string | undefined {
  let hasNumericObjectKey = false;
  const prepare = (val: unknown): unknown => {
    if (val === null || typeof val !== "object") return val;
    if (Array.isArray(val)) {
      let copy: unknown[] | undefined;
      for (let i = 0; i < val.length; i++) {
        const item = val[i];
        const next = prepare(item);
        if (hasNumericObjectKey) return undefined;
        if (copy !== undefined) copy[i] = next;
        else if (next !== item) {
          copy = val.slice(0, i);
          copy.length = val.length;
          copy[i] = next;
        }
      }
      return copy ?? val;
    }
    const rec = val as Record<string, unknown>;
    const keys = Object.keys(rec);
    const len = keys.length;
    if (len === 0) return rec;
    let sorted = true;
    for (let i = 0; i < len; i++) {
      const k = keys[i]!;
      const c0 = k.charCodeAt(0);
      if (c0 >= 48 && c0 <= 57 && len > 1) {
        hasNumericObjectKey = true;
        return undefined;
      }
      if (i > 0 && keys[i - 1]! > k) sorted = false;
    }
    if (sorted) {
      let copy: Record<string, unknown> | undefined;
      for (let i = 0; i < len; i++) {
        const k = keys[i]!;
        const v = rec[k];
        if (v === undefined) continue;
        const next = prepare(v);
        if (hasNumericObjectKey) return undefined;
        if (copy !== undefined) copy[k] = next;
        else if (next !== v) {
          copy = {};
          for (let j = 0; j < i; j++) {
            const pk = keys[j]!;
            if (rec[pk] !== undefined) copy[pk] = rec[pk];
          }
          copy[k] = next;
        }
      }
      return copy ?? rec;
    }
    keys.sort();
    const out: Record<string, unknown> = {};
    for (let i = 0; i < len; i++) {
      const k = keys[i]!;
      const v = rec[k];
      if (v === undefined) continue;
      const next = prepare(v);
      if (hasNumericObjectKey) return undefined;
      out[k] = next;
    }
    return out;
  };

  void sortKeysRecursive;
  const prepared = prepare(value);
  if (hasNumericObjectKey) return undefined;
  return JSON.stringify(prepared);
}

export function hashCanonicalJson(value: unknown): string {
  const json = tryFastCanonicalStringify(value) ?? canonicalJsonFallback(value);
  return createHash("sha256").update(json).digest("hex");
}

export function boardCommandRequestHash(command: BoardCommand): string {
  const { commandId, clientTimestamp, ...semanticCommand } = command;
  void commandId;
  void clientTimestamp;
  return `${BOARD_COMMAND_HASH_VERSION}:${hashCanonicalJson(semanticCommand)}`;
}

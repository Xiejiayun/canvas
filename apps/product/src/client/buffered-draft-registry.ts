export interface BufferedDraftController {
  update(key: string, value: string, commit: (raw: string) => void): void;
  rebindCommit(key: string, commit: (raw: string) => void): void;
  flush(key?: string): boolean;
  hasPending(key?: string): boolean;
}

export function createBufferedDraftController(): BufferedDraftController {
  const pending = new Map<string, { value: string; commit: (raw: string) => void }>();
  return {
    update(key, value, commit) {
      pending.set(key, { value, commit });
    },
    rebindCommit(key, commit) {
      const entry = pending.get(key);
      if (entry !== undefined) entry.commit = commit;
    },
    flush(key) {
      if (key !== undefined) {
        const entry = pending.get(key);
        if (entry === undefined) return false;
        pending.delete(key);
        entry.commit(entry.value);
        return true;
      }
      if (pending.size === 0) return false;
      const entries = [...pending.entries()];
      pending.clear();
      for (const [, entry] of entries) entry.commit(entry.value);
      return true;
    },
    hasPending(key) {
      return key === undefined ? pending.size > 0 : pending.has(key);
    },
  };
}

export interface BufferedDraftRegistry {
  register(key: string, flush: () => void): () => void;
  flushAll(): void;
}

export function createBufferedDraftRegistry(): BufferedDraftRegistry {
  const flushers = new Map<string, () => void>();
  return {
    register(key, flush) {
      flushers.set(key, flush);
      return () => {
        if (flushers.get(key) === flush) flushers.delete(key);
      };
    },
    flushAll() {
      for (const flush of [...flushers.values()]) flush();
    },
  };
}

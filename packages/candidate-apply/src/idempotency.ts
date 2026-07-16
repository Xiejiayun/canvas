import { isDeepStrictEqual } from "node:util";
import { reject } from "./errors.js";
import type {
  CandidateApplyIdempotencyRecord,
  CandidateApplyIdempotencyStore,
} from "./types.js";

function clone<T>(value: T): T {
  return structuredClone(value);
}

export class InMemoryCandidateApplyIdempotencyStore
  implements CandidateApplyIdempotencyStore
{
  readonly #records = new Map<string, CandidateApplyIdempotencyRecord>();

  async get(
    scope: string,
    idempotencyKey: string,
  ): Promise<CandidateApplyIdempotencyRecord | undefined> {
    const record = this.#records.get(`${scope}:${idempotencyKey}`);
    return record === undefined ? undefined : clone(record);
  }

  async save(record: CandidateApplyIdempotencyRecord): Promise<void> {
    const key = `${record.scope}:${record.idempotencyKey}`;
    const existing = this.#records.get(key);
    if (existing !== undefined) {
      if (existing.requestHash !== record.requestHash) {
        reject("idempotency_key_reused", "idempotency key was reused with a different request", {
          scope: record.scope,
          idempotencyKey: record.idempotencyKey,
        });
      }
      if (!isDeepStrictEqual(existing.result, record.result)) {
        reject("idempotency_result_conflict", "idempotency replay produced a different result", {
          scope: record.scope,
          idempotencyKey: record.idempotencyKey,
        });
      }
      return;
    }
    this.#records.set(key, clone(record));
  }
}

import { isDeepStrictEqual } from "node:util";
import { reject } from "./errors.js";
import type {
  CandidateApplyIdempotencyKey,
  CandidateApplyIdempotencyRecord,
  CandidateApplyIdempotencyStore,
} from "./types.js";

function clone<T>(value: T): T {
  return structuredClone(value);
}

function mapKey(key: CandidateApplyIdempotencyKey): string {
  return JSON.stringify([key.actorId, key.candidateSetId, key.idempotencyKey]);
}

export class InMemoryCandidateApplyIdempotencyStore
  implements CandidateApplyIdempotencyStore
{
  readonly #records = new Map<string, CandidateApplyIdempotencyRecord>();

  async get(
    key: CandidateApplyIdempotencyKey,
  ): Promise<CandidateApplyIdempotencyRecord | undefined> {
    const record = this.#records.get(mapKey(key));
    return record === undefined ? undefined : clone(record);
  }

  async save(record: CandidateApplyIdempotencyRecord): Promise<void> {
    const key = mapKey(record);
    const existing = this.#records.get(key);
    if (existing !== undefined) {
      if (existing.requestHash !== record.requestHash) {
        reject("idempotency_key_reused", "idempotency key was reused with a different request", {
          actorId: record.actorId,
          candidateSetId: record.candidateSetId,
          idempotencyKey: record.idempotencyKey,
        });
      }
      if (!isDeepStrictEqual(existing.result, record.result)) {
        reject("idempotency_result_conflict", "idempotency replay produced a different result", {
          actorId: record.actorId,
          candidateSetId: record.candidateSetId,
          idempotencyKey: record.idempotencyKey,
        });
      }
      return;
    }
    this.#records.set(key, clone(record));
  }
}

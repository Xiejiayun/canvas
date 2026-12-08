import type { OutboxEvent, PersistencePort } from "@societas/persistence-ports";

import { OutboxRelayRejected } from "./errors.js";

export type OutboxRelayPort = {
  listPendingOutboxEvents(afterSequence?: number, limit?: number): Promise<OutboxEvent[]>;
  markOutboxEventPublished(eventId: string, publishedAt: string): Promise<void>;
  markOutboxEventsPublished?(eventIds: readonly string[], publishedAt: string): Promise<void>;
};

export interface RetryContext {
  event: OutboxEvent;
  attempt: number;
  error: unknown;
}

export interface OutboxRelayOptions {
  port: OutboxRelayPort;
  clock: () => string;
  publish: (event: OutboxEvent) => Promise<void>;
  maxAttempts?: number;
  backoff?: (context: RetryContext) => Promise<void>;
  /**
   * Optional batch size for fetching pending events and batch-marking published
   * events when the port implements `markOutboxEventsPublished`.
   */
  batchSize?: number;
}

export type RelayRunResult =
  | { status: "drained"; publishedEventIds: string[] }
  | { status: "stopped"; publishedEventIds: string[] }
  | {
      status: "failed";
      publishedEventIds: string[];
      failedEventId: string;
      attempts: number;
      error: unknown;
    };

export class OutboxRelay {
  readonly #port: OutboxRelayPort;
  readonly #clock: () => string;
  readonly #publish: (event: OutboxEvent) => Promise<void>;
  readonly #maxAttempts: number;
  readonly #backoff: (context: RetryContext) => Promise<void>;
  readonly #batchSize: number | undefined;
  #stopRequested = false;
  #running = false;

  constructor(options: OutboxRelayOptions) {
    const maxAttempts = options.maxAttempts ?? 1;
    if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
      throw new OutboxRelayRejected(
        "invalid_configuration",
        "maxAttempts must be a positive safe integer",
      );
    }
    if (
      options.batchSize !== undefined
      && (!Number.isSafeInteger(options.batchSize) || options.batchSize < 1)
    ) {
      throw new OutboxRelayRejected(
        "invalid_configuration",
        "batchSize must be a positive safe integer",
      );
    }
    this.#port = options.port;
    this.#clock = options.clock;
    this.#publish = options.publish;
    this.#maxAttempts = maxAttempts;
    this.#backoff = options.backoff ?? (() => Promise.resolve());
    this.#batchSize = options.batchSize;
  }

  requestStop(): void {
    this.#stopRequested = true;
  }

  resume(): void {
    this.#stopRequested = false;
  }

  async #markBatch(
    pendingMarkEvents: OutboxEvent[],
    publishedEventIds: string[],
  ): Promise<
    | { ok: true }
    | { ok: false; failedEventId: string; attempts: number; error: unknown }
  > {
    if (pendingMarkEvents.length === 0) return { ok: true };
    const markMany = this.#port.markOutboxEventsPublished;
    if (markMany !== undefined) {
      const eventIds = pendingMarkEvents.map((item) => item.eventId);
      const lastEvent = pendingMarkEvents[pendingMarkEvents.length - 1]!;
      let lastError: unknown;
      for (let attempt = 1; attempt <= this.#maxAttempts; attempt += 1) {
        try {
          await markMany.call(this.#port, eventIds, this.#clock());
          publishedEventIds.push(...eventIds);
          pendingMarkEvents.length = 0;
          return { ok: true };
        } catch (error) {
          lastError = error;
          if (attempt < this.#maxAttempts) {
            await this.#backoff({ event: lastEvent, attempt, error });
          }
        }
      }
      return {
        ok: false,
        failedEventId: lastEvent.eventId,
        attempts: this.#maxAttempts,
        error: lastError,
      };
    }
    return { ok: true };
  }

  async runOnce(afterSequence?: number): Promise<RelayRunResult> {
    if (this.#running) {
      throw new OutboxRelayRejected("relay_already_running", "relay run is already active");
    }
    this.#running = true;
    const publishedEventIds: string[] = [];
    try {
      const events = this.#batchSize === undefined
        ? await this.#port.listPendingOutboxEvents(afterSequence)
        : await this.#port.listPendingOutboxEvents(afterSequence, this.#batchSize);

      if (this.#batchSize !== undefined && this.#port.markOutboxEventsPublished !== undefined) {
        const pendingMarkEvents: OutboxEvent[] = [];
        for (const event of events) {
          if (this.#stopRequested) {
            const flushed = await this.#markBatch(pendingMarkEvents, publishedEventIds);
            if (!flushed.ok) {
              return {
                status: "failed",
                publishedEventIds,
                failedEventId: flushed.failedEventId,
                attempts: flushed.attempts,
                error: flushed.error,
              };
            }
            return { status: "stopped", publishedEventIds };
          }
          let lastError: unknown;
          for (let attempt = 1; attempt <= this.#maxAttempts; attempt += 1) {
            try {
              await this.#publish(event);
              pendingMarkEvents.push(event);
              lastError = undefined;
              break;
            } catch (error) {
              lastError = error;
              if (attempt < this.#maxAttempts) {
                await this.#backoff({ event, attempt, error });
              }
            }
          }
          if (lastError !== undefined) {
            const flushed = await this.#markBatch(pendingMarkEvents, publishedEventIds);
            if (!flushed.ok) {
              return {
                status: "failed",
                publishedEventIds,
                failedEventId: flushed.failedEventId,
                attempts: flushed.attempts,
                error: flushed.error,
              };
            }
            return {
              status: "failed",
              publishedEventIds,
              failedEventId: event.eventId,
              attempts: this.#maxAttempts,
              error: lastError,
            };
          }
        }
        const flushed = await this.#markBatch(pendingMarkEvents, publishedEventIds);
        if (!flushed.ok) {
          return {
            status: "failed",
            publishedEventIds,
            failedEventId: flushed.failedEventId,
            attempts: flushed.attempts,
            error: flushed.error,
          };
        }
        return {
          status: this.#stopRequested ? "stopped" : "drained",
          publishedEventIds,
        };
      }

      for (const event of events) {
        if (this.#stopRequested) return { status: "stopped", publishedEventIds };
        let lastError: unknown;
        for (let attempt = 1; attempt <= this.#maxAttempts; attempt += 1) {
          try {
            await this.#publish(event);
            await this.#port.markOutboxEventPublished(event.eventId, this.#clock());
            publishedEventIds.push(event.eventId);
            lastError = undefined;
            break;
          } catch (error) {
            lastError = error;
            if (attempt < this.#maxAttempts) {
              await this.#backoff({ event, attempt, error });
            }
          }
        }
        if (lastError !== undefined) {
          return {
            status: "failed",
            publishedEventIds,
            failedEventId: event.eventId,
            attempts: this.#maxAttempts,
            error: lastError,
          };
        }
      }
      return {
        status: this.#stopRequested ? "stopped" : "drained",
        publishedEventIds,
      };
    } finally {
      this.#running = false;
    }
  }
}

export type _EnsurePersistencePortCompatibility = PersistencePort extends OutboxRelayPort ? true : never;

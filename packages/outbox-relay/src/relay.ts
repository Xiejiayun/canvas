import type { OutboxEvent, PersistencePort } from "@societas/persistence-ports";

import { OutboxRelayRejected } from "./errors.js";

export type OutboxRelayPort = Pick<
  PersistencePort,
  "listPendingOutboxEvents" | "markOutboxEventPublished"
>;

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
    this.#port = options.port;
    this.#clock = options.clock;
    this.#publish = options.publish;
    this.#maxAttempts = maxAttempts;
    this.#backoff = options.backoff ?? (() => Promise.resolve());
  }

  requestStop(): void {
    this.#stopRequested = true;
  }

  resume(): void {
    this.#stopRequested = false;
  }

  async runOnce(afterSequence?: number): Promise<RelayRunResult> {
    if (this.#running) {
      throw new OutboxRelayRejected("relay_already_running", "relay run is already active");
    }
    this.#running = true;
    const publishedEventIds: string[] = [];
    try {
      const events = await this.#port.listPendingOutboxEvents(afterSequence);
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

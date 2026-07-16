import type { BoardReadModel, BuildBoardReadModelOptions } from "@societas/board-read-model";
import { projectBoardReadModelFromOutbox } from "@societas/outbox-projection";
import type { OutboxEvent } from "@societas/persistence-ports";

import { rejectOutboxRelayProjection } from "./errors.js";

export interface ProjectionSink {
  publish(event: OutboxEvent): Promise<void>;
  collectedEvents(): OutboxEvent[];
  project(options?: BuildBoardReadModelOptions): BoardReadModel;
}

export function createProjectionSink(): ProjectionSink {
  const events: OutboxEvent[] = [];
  const seenEvents = new Map<string, string>();

  return {
    async publish(event: OutboxEvent): Promise<void> {
      const fingerprint = JSON.stringify(event);
      const previous = seenEvents.get(event.eventId);
      if (previous !== undefined) {
        if (previous !== fingerprint) {
          rejectOutboxRelayProjection(
            "duplicate_event",
            "outbox event id was redelivered with a different body",
            { eventId: event.eventId },
          );
        }
        return;
      }
      seenEvents.set(event.eventId, fingerprint);
      events.push(structuredClone(event));
    },
    collectedEvents(): OutboxEvent[] {
      return events.map((event) => structuredClone(event));
    },
    project(options?: BuildBoardReadModelOptions): BoardReadModel {
      return projectBoardReadModelFromOutbox(
        events,
        options === undefined ? undefined : { readModelOptions: options },
      ).readModel;
    },
  };
}

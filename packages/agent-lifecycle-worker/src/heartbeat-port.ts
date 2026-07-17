// The worker-facing heartbeat port. Task #112 froze this as a SEPARATE port from the pure
// `AgentLifecyclePort`: the pure lifecycle contract does NOT expose heartbeat, so it is
// not implicitly widened. The PostgreSQL facade (task #122) implements a structurally
// compatible `heartbeatAttempt(attemptId, input)` method, and the worker heartbeats a
// running attempt's fenced lease through this port WHILE the provider executes.
//
// `HeartbeatInput` and `DurableTaskAttempt` are reused from `@societas/agent-lifecycle`
// so the facade method is structurally assignable to this port with no import of the
// worker package (no cross-package file overlap).

import type { ID } from "@societas/board-schema";
import type { DurableTaskAttempt, HeartbeatInput } from "@societas/agent-lifecycle";

export interface AgentLifecycleHeartbeatPort {
  heartbeatAttempt(attemptId: ID, input: HeartbeatInput): Promise<DurableTaskAttempt>;
}

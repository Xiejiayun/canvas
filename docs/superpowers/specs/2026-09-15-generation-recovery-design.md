# Generation recovery after server interruption

The current generation endpoint writes the artifact and board only after the provider returns. Plans, completed page previews and the original request have no durable generation record. A restarted server therefore returns an empty workspace for an unfinished initial generation.

## Outcome

Save the generation request before starting the provider. Save recoverable plans and valid intermediate artifacts before presenting completed pages. Reopening the same canvas must show its original request, completed page previews and an explicit resume action. Resuming preserves the generation/artifact identities and starts from the last durable checkpoint. An in-progress model response may be repeated; completed work must remain available.

## Design

Use the existing PostgreSQL database with an additive generation-run table, scoped to project, board and initiating actor. Store the normalized request, pinned context and references, progress, page previews and provider checkpoint as JSON. Do not store credentials or raw provider errors.

An expiring ownership lease prevents two processes from resuming the same run. Heartbeats renew ownership without imposing a maximum generation duration. Checkpoint and terminal writes require the current lease owner. A crashed process leaves a recoverable record after lease expiry. Successful artifact/board persistence remains idempotent.

Providers accept a checkpoint and an awaited checkpoint callback. Copilot restores its plan and generated files into a fresh workspace, skips completed work and reruns required visual inspection. The HTTP model provider resumes from its latest valid candidate and design plan. Unfinished output that has not reached a validated checkpoint is regenerated.

Workspace responses include saved generations and their public progress/previews. The browser reconstructs interrupted placeholders and conversation entries, polls live runs, and resumes through a scoped streaming endpoint. Repeated failures retain saved previews. Completed runs produce one authoritative artifact placement.

## Scope and constraints

- Cover durable web canvas initial generation, new generation and variants through `/generations`.
- Preserve explicit cancellation, disconnect cleanup, deployment draining and account/board authorization.
- Keep existing drafts, editor changes, agent-task editing and desktop persistence contracts unchanged.
- No new infrastructure or dependencies. Node >=24, pnpm >=10 and PostgreSQL remain the runtime stack.
- Previously lost, never-persisted work cannot be reconstructed by this change.

## Verification

Verify provider interruption/resume with deterministic transport fixtures, actual PostgreSQL persistence across runtime/process replacement, lease contention and stale-writer rejection, project/board/actor scoping, HTTP streaming/draining, and browser reload/resume through the real product UI. Record which checks use a controlled provider. Run repository typecheck, lint, tests and production build after integration.

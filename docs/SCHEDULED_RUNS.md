# Scheduled Workflow Runs

Canvas schedules a saved Workflow Graph on a daily, weekly, or custom interval.
Each occurrence creates a new immutable Workflow Run pinned to the Graph revision
that is current when the worker triggers. Existing Runs are never overwritten.

## Cadences

- `daily`: `HH:mm` in an IANA time zone.
- `weekly`: one or more ISO weekdays (`1` Monday through `7` Sunday), `HH:mm`,
  and an IANA time zone.
- `custom`: an interval from 60 through 43,200 minutes and an ISO `startsAt`.

Daily and weekly schedules use wall-clock time. A nonexistent daylight-saving
minute is skipped; a repeated fallback minute runs once. If the Product runtime
is unavailable, recovery coalesces missed intervals into one overdue Run and
then computes the next occurrence from the actual trigger time.

## Ownership, history, and limits

- Project owners and editors create, pause, and resume schedules.
- Every Project member, including commenters and viewers, can inspect schedules
  and trigger history.
- A schedule remains Project-owned and continues if its creator later leaves.
- Each trigger records planned time, actual trigger time, pinned Graph version,
  and either its Run ID or a closed failure code.
- Each Project may retain 200 schedules, of which at most 50 may be active.

The PostgreSQL worker claims due schedules through expiring leases. Run and
idempotency IDs are deterministic per occurrence, so a crash after Run creation
replays the same Run instead of duplicating work. A schedule cannot be paused
while its occurrence is being finalized.

## Product and API routes

The Scheduled Runs panel follows the selected workflow. Switching workflows
clears the previous list, history, and unfinished schedule form before loading
the new list. A failed load is not an indication that no schedules exist.
Creation waits for the first list request to finish. Creating, pausing,
resuming, or checking history supersedes older panel refreshes. The visible
panel resumes polling 15 seconds after the action settles. A successful poll
does not dismiss an action error; the next action clears it.

On short screens, scroll anywhere in the form or list to reach the remaining
schedules. The graph selector and the panel's close button stay accessible.

Cookie-authenticated product routes:

- `GET /api/projects/:projectId/workflow-schedules?graphId=:graphId`
- `GET /api/projects/:projectId/workflow-schedules/:scheduleId`
- `POST /api/projects/:projectId/workflows/:graphId/schedules`
- `POST /api/projects/:projectId/workflow-schedules/:scheduleId/pause`
- `POST /api/projects/:projectId/workflow-schedules/:scheduleId/resume`
- `GET /api/projects/:projectId/workflow-schedules/:scheduleId/triggers`

The same operations are available to scoped Project API tokens under
`/api/v1/projects/:projectId/schedules` and
`/api/v1/projects/:projectId/graphs/:graphId/schedules`. Read tokens can inspect;
write tokens can mutate. TypeScript and Python SDKs expose matching methods.

## Operations

`WORKFLOW_SCHEDULE_POLL_MS` controls the due-schedule poll interval. It defaults
to `1000` and is bounded to 1–60,000 milliseconds. Keep at least one Product
replica running while PostgreSQL is the only queue; scaling to zero prevents the
worker from waking at the planned time.

Monitor `/ready`, worker failures, the count of overdue active schedules, and
failed trigger history. Database backups must include schedule, trigger, Graph,
and Run tables as one consistency domain.

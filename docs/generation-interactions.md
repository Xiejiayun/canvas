# Generation questions and permissions

One `GenerationInteractionBroker` belongs to each Product runtime composition and is shared by the HTTP server and queued edit worker. Request-bound generations continue to receive dialogs in their NDJSON stream. Queued edits open a task scope with the persisted requesting actor and task ID; their provider receives that scope's `onInteraction` callback and `AbortSignal`.

The signed-in requester polls `GET /api/account/generation-interactions?taskId=...`. It returns only that actor's currently pending dialogs for that task; there is no endpoint for listing all tasks or users. Both generation modes reply through `POST /api/account/generation-interactions/:id`. Replies are validated against the original question or permission request, are accepted once, and become unavailable on completion, cancellation, expiry, or retry. A permission denial is never converted to approval.

An accepted durable task cancellation aborts the active provider scope immediately. Failed or unauthorized cancellation does not abort another user's work. Worker and server shutdown close pending scopes before waiting for provider completion. UI polling clears task cards on terminal status and ignores older polls for already answered dialogs.

Dialogs are intentionally in memory for the current single-replica deployment. They are not durable across restart: old replies return unavailable, and a reclaimed or retried worker attempt asks again with new IDs. Multiple Product replicas would require a shared broker or request routing tied to the worker before enabling these dialogs across replicas.

Generation has no fixed elapsed-time limit. The provider, generation HTTP routes,
desktop request and task monitor wait for completion, failure or cancellation.
Existing connection `timeoutMs` fields remain compatible with saved settings and
older clients; generation does not use them as a deadline. Connection probes and
ordinary API operations retain their own deadlines.

Generation dialogs omit `expiresAt` and remain answerable while their scope is
active. Callers that explicitly supply an expiry still receive an expiring dialog.
After a signed-in project generation or resume acquires its database lease,
closing the HTTP connection detaches the observer rather than cancelling the
provider. The server continues saving progress and still counts the run during
deployment drain. Reopen the original canvas to read the saved state.

Pending dialogs cannot move to a new connection. A disconnect with an unanswered
dialog, or a new question or permission request after disconnect, interrupts the
run for explicit recovery without granting permission. Disconnect still cancels
unclaimed, anonymous and account-only requests. Explicit cancellation and server
shutdown still abort the provider and reject pending dialogs. NDJSON responses
send a blank line every 15 seconds; clients ignore blank lines.

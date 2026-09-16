# Generation continuation

An unavailable auxiliary operation must not discard an editable draft. A completed generation may contain `skipped` steps and bounded `warnings`; skipped work is never counted as successfully performed, and source links still require real tool evidence.

| Stage | Recovery behavior |
| --- | --- |
| TODO planning | After two invalid plans, Copilot generates directly from the original request with a planning warning. |
| Search, research, analysis, workspace work | Keep the normal completion/evidence checks and repair turn. If still incomplete, stop and synchronize pending shell work, save the step as skipped, and continue. Later prompts receive the missing-verification warning. |
| Delegated research/review | Request cancellation of unfinished background agents; preserve the warning if that auxiliary RPC is unavailable. Runtime shutdown remains required before returning. |
| Unavailable question interface | Tell the model there is no user answer; leave consequential choices unspecified. Never invent user consent. Explicit user cancellation still stops generation. |
| Design and page planning | A missing or malformed auxiliary plan does not prevent creation of valid source. User-selected purpose and scoped edit constraints still apply. |
| Page previews | Final source may be submitted without separate publication calls. Previously published pages are retained from their saved source and revalidated if omitted by a later candidate. Missing planned work remains visible as a warning. |
| Visual review | Continue attempting real inspection and refinement. Unavailable inspection, invalid reviewer output, or unresolved findings yield an explicitly unreviewed draft. Successful inspection after recovery clears resolved review warnings. |
| Final submission | After repair attempts, use an already validated candidate if one exists, retain warnings, and run the normal final artifact checks. Never manufacture a substitute artifact. |
| Progress notification | A failing presentation callback cannot cancel durably saved work. Storage failures remain terminal. |

Warnings survive streaming, saved generation history, checkpoint recovery, and Desktop transport. The UI shows completed and skipped counts separately and labels the result “Completed with warnings”. `generation.finished` logs the final skipped count and allowlisted warning codes, including completed-checkpoint replays.

## Boundaries that still stop execution

- Explicit cancellation and a missing user answer while an interactive client is waiting for that answer.
- Missing provider credentials, authentication/authorization rejection, or a provider session that cannot execute the main generation.
- No source-valid artifact after repair, invalid artifact identity/purpose/edit scope, unsafe paths/resources, or source limits.
- Failed durable writes, lease loss, concurrent write conflicts, and a workspace that cannot be safely stopped or synchronized.
- Failure to stop owned processes or clear isolated credential state.

These conditions cannot safely be relabeled as successful generation. Existing checkpoints remain available wherever persistence succeeded.

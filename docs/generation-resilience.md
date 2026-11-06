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
| Copilot native Scene/Poster submission and image review | Permit only that session's dedicated submission tool, preserving managed approval requirements. If the session becomes idle without an accepted result, allow one repair turn in the same pinned session and original timeout/cancellation budget. Text alone never counts as a submitted artifact or image review; rejected operations retain their validation diagnostics. |
| Scene quality objects | The host compiles bounded recipes into actual textured GLBs and validates the whole operation batch, selection, locks and budgets before uploading. Only host-observed upload receipts extend resource authority; model-provided hashes and bindings do not. Private generation checkpoints retain those receipts so review and resume read the same bytes. PostgreSQL uploads expire after 24 hours; an uncommitted checkpoint does not extend that lifetime. Expired bytes fail admission explicitly. Committed revision manifests retain their adopted bytes independently of upload expiry. |
| Progress notification | A failing presentation callback cannot cancel durably saved work. Storage failures remain terminal. |

Warnings survive streaming, saved generation history, checkpoint recovery, and Desktop transport. The UI shows completed and skipped counts separately and labels the result “Completed with warnings”. `generation.finished` logs the final skipped count and allowlisted warning codes, including completed-checkpoint replays.

## Boundaries that still stop execution

- Explicit cancellation and a missing user answer while an interactive client is waiting for that answer.
- Missing provider credentials, authentication/authorization rejection, or a provider session that cannot execute the main generation.
- No source-valid artifact after repair, invalid artifact identity/purpose/edit scope, unsafe paths/resources, or source limits.
- Failed durable writes, lease loss, concurrent write conflicts, and a workspace that cannot be safely stopped or synchronized.
- Failure to stop owned processes or clear isolated credential state.

These conditions cannot safely be relabeled as successful generation. Existing checkpoints remain available wherever persistence succeeded.

## Live native submission acceptance

The opt-in native quality harness can use an existing authorized GitHub CLI account
with Copilot access (or `CANVAS_COPILOT_TEST_TOKEN` supplied privately). This case
uses the original prompt `创建一张3D的户型图，300平`, real model inference,
the local HTTP native renderer, and screenshot-informed review:

```powershell
$env:CANVAS_NATIVE_PROVIDER = 'copilot'
$env:CANVAS_NATIVE_TEST_MODEL = 'gpt-5.6-sol'
$env:CANVAS_NATIVE_QUALITY_SCENARIO = 'floor-plan-300'
pnpm test:native-quality:live
```

This command rebuilds the native editors before Browser Runner. Rebuilding only
Browser Runner can bundle stale editor output from a reused worktree, so those
images cannot establish rendering quality for the reported source commit.
The harness records the renderer entry and editor bundle hashes with source
identity; run it through this command after changing or integrating source.

Results, source identity, editable documents, checkpoints, review feedback and PNGs
are retained under `output/native-generation-quality-live/`. Invalid edit attempts
also retain their bounded rejected operations and pinned synthetic document for
local compiler replay; the record explicitly identifies an omitted oversized
proposal. Provider settings and credentials are excluded. This diagnostic output
belongs only to the opt-in fixed-brief harness, not production checkpoints.
Credentials are kept
in memory. This does not exercise production OAuth or certify physical dimensions;
inspect the rendered result before treating the run as accepted. Omitting
`CANVAS_NATIVE_PROVIDER` preserves the OpenAI-compatible local-model path.

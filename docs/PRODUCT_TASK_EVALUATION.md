# Product task evaluation

Status: evaluation protocol and synthetic task pack, version 1. No task in the
synthetic twenty-case pack below has a recorded live-model or human-acceptance
result. The four journeys, twenty stage cases and three-state outcome protocol
prepare the M3/M6 work in [product milestones](PRODUCT_MILESTONES.md); they do not
establish product-market fit, retention, willingness to pay or comparative
superiority.

These are fictional, reproducible briefs. Replace or supplement them with
consented target-user projects for a real pilot, retaining a separately versioned
input pack and its provenance. Existing [HTML App](HTML_APPS_ACCEPTANCE.md) and
[Web/Mobile](WEB_MOBILE_PROTOTYPES_ACCEPTANCE.md) records establish their stated
historical engineering scope, not results for this pack or today's models.

## Decision this evaluation supports

Can a product manager or small team turn requirements into an interaction
proposal that another person can review, operate, revise and use for handoff?

Evaluate the actual product entry points and saved/exported artifacts. The
[HTML App guide](HTML_APPS.md) describes the current frontend execution boundary;
the [account guide](GOOGLE_AUTH.md) describes supported model routes. All business
actions in this pack are explicitly simulated. A prototype success state must
not claim a real appointment, payment, notification or production write occurred.

Keep three conclusions separate:

- Engineering gates cover the tested contracts and integration behavior.
- Live-model trials measure generated results for recorded inputs and models.
- Human trials establish whether the recorded participants accept and can use
  those results. An agent's inspection or a model's review is not human approval.

### Three-state outcome separation

Every stage-attempt record MUST report three distinct outcome fields and NEVER
conflate them:

| Field | Type / allowed values | Meaning |
| --- | --- | --- |
| `operable` | `boolean \| null` | Whether independent browser interaction and delivery checks work (primary path, validation/error recovery, responsive widths, keyboard reachability and portable export execution). Use `null` when checks did not run or no runnable artifact was produced. |
| `modelApproved` | `boolean \| null` | Whether automatic visual and factual-consistency review approved the candidate. Use `null` when automatic review is unconfigured, skipped or did not complete. |
| `humanDecision` | `"accepted_as_is" \| "accepted_with_minor_edits" \| "needs_major_revision" \| "rejected" \| "abandoned" \| "failed" \| "not_run" \| "blocked_by_prior_stage" \| "unsupported"` | Target-user adoption verdict after exercising the stage artifact against the acceptance criteria. |

Passing engineering/operability checks (`operable: true`) does NOT imply automatic
review approval (`modelApproved: true`) or user acceptance. Likewise,
`operable: true` combined with `modelApproved: true` does NOT guarantee factual
fidelity or human acceptance (`accepted_as_is` / `accepted_with_minor_edits`),
and `modelApproved: false` does not by itself determine whether independent
browser interactions work (`operable: true`).

## Run protocol

1. Before starting, record the suite version, selected journeys, product commit
   or release, Web/Desktop runtime, account capability, model/provider and model
   version when available. Choose the same deliverable contract, time/cost cap
   and permitted assistance for every compared method. Keep credentials out of
   records. If pricing or model identity is unavailable, record it as unknown.
2. Freeze the input packet and acceptance criteria. For a first-generation
   trial, supply the common instruction and the named packet verbatim. Save the
   complete submitted input and its hash. Do not improve the prompt after seeing
   an output and then count that output as the first attempt.
3. Capture the first artifact before human or evaluator repairs. Inspect it and
   exercise the task. Record `firstVisiblePreviewSeconds`, `readySeconds`,
   `phaseBreakdown`, `qualityFindings`, and every retry, model repair, local edit,
   failed call and abandoned attempt. Separate automatic repairs from human
   revision rounds.
4. Continue each journey through its five stages. Pin the saved artifact/revision
   or exported content hash at every boundary. Fork an unchanged checkpoint for
   repeated edit trials; never silently use the previous trial's improved output.
5. Record `operable` from independent interaction and delivery verification,
   record `modelApproved` from the automatic review receipt (when configured),
   and have a target-role reviewer exercise the acceptance steps, record
   `humanDecision`, and cite the failing behavior or evidence. Label author-only
   decisions as author acceptance, without claiming independent review. An
   agent-only result leaves `humanDecision` unresolved (`not_run` for target
   users). A second reviewer may resolve disputed decisions; retain both
   original assessments.
6. Deliver the selected result to a separate browser context or the intended
   recipient and test the stated contract there. Record dependencies, omissions
   and required manual steps. A saved screenshot alone is insufficient for an
   interactive deliverable.
7. Return on the next calendar day in the reviewer's recorded time zone after at
   least 16 elapsed hours for the final stage. Record both timestamps and use the
   persisted project. An immediate reload is a separate recovery check and cannot
   satisfy this stage. Cross-device continuation is a separate,
   capability-dependent trial; same-device reopening must not be reported as
   cloud synchronization.

Use the user's current working method as the primary baseline. Optional trials
with Manus, Genspark, Notion or another tool require actual access and the same
inputs and outcome criteria. A method may use multiple tools if that is the
declared baseline; include all its time, cost and transfer steps. Report an
unsupported capability explicitly by setting `humanDecision` to `"unsupported"`
(and keeping `operable` and `modelApproved` as `null` unless checks actually ran).
Do not remove unsupported cases from coverage or interpret them as a measured
failure of generation quality.

The twenty cases are correlated stages of **four journeys**, not twenty
independent user samples. If a stage cannot start because its input checkpoint
was not produced, mark `humanDecision` as `"blocked_by_prior_stage"` and keep
the journey incomplete. For isolated stage diagnostics, a supplied checkpoint is
allowed only with its origin stated; those results do not count as a completed
end-to-end journey.

A checkpoint contains authored source, its version and recorded review/handoff
notes. Simulated business interactions are session state unless explicitly saved
into the authored fixture; the pack does not assume a business backend or durable
iframe form storage. Check back/retry preservation within an operating session.
For subsequent edits and next-day trials, compare the pinned authored facts,
behavior and reviewer feedback, and record any extra work needed to reconstruct
them. Keep trial-entered values distinct from authored sample defaults.

## Common instruction and acceptance rules

Prepend this instruction to each initial brief:

> Build an editable, responsive browser prototype for product review. Use the
> supplied facts and identifiers exactly. Mark business actions as a local demo;
> do not send messages or connect to a real business backend. Implement the
> primary journey, validation, an empty state and a recoverable simulated failure.
> Keep user-entered values when navigating back or retrying. Make unsupported or
> missing business facts explicit instead of inventing them. Use English labels
> except for supplied names. The proposal must work at 1440px and 390px widths
> and support keyboard operation of the primary task.

For every applicable stage, the reviewer checks:

- **Facts:** supplied prices, dates, people, IDs and rules are preserved. Missing
  information stays unknown. No invented operational claim or external action.
- **Task:** the requested journey is complete, including the named invalid input
  and recovery path. Attractive static screens cannot pass an interaction task.
- **Clarity:** the primary action, current state, errors and next step are
  understandable without the evaluator explaining the UI. Labels identify their
  controls; information hierarchy and visual treatment are consistent.
- **Usability:** required content and actions remain reachable at both widths;
  keyboard users can complete the main path and see focus. This check is not a
  full accessibility conformance audit.
- **Continuity:** scoped edits retain unaffected facts and behavior. The version
  reviewed, saved and delivered is identifiable, and the next-day continuation
  uses that version or an explicitly recorded successor.

Allowed `humanDecision` values are:

- `accepted_as_is`: target-role reviewer accepts the stage result without further edits.
- `accepted_with_minor_edits`: target-role reviewer accepts the stage result after minor local or copy edits (recorded separately in `humanRevisionRounds` and `activeHumanMinutes`).
- `needs_major_revision`: candidate ran or rendered, but fails required facts, journey behavior or clarity and requires substantial rework before adoption.
- `rejected`: reviewer rejects the artifact as unsuitable for the stage task.
- `abandoned`: operator or participant stopped the attempt before completion (including hitting a time/cost cap).
- `failed`: generation, runtime, save or delivery failed so no valid deliverable completed within the attempt.
- `not_run`: stage has not been executed yet.
- `blocked_by_prior_stage`: stage could not start because the required prior checkpoint was not produced.
- `unsupported`: the declared runtime, account path or baseline method lacks the required capability.

Human acceptance (`accepted_as_is` or `accepted_with_minor_edits`) requires every
mandatory criterion for that stage. Record optional polish separately; a visual
score cannot compensate for a broken journey, wrong fact or lost work. Record
any independent defect (factual invention, visual warning, clipping, probe gap)
in `qualityFindings` regardless of `operable` or `modelApproved`. Failures found
after acceptance require a new decision linked to the earlier one.

## Input packets

All names and records below are synthetic. Store the exact packet with each run.
Dates are fixed fixture values, not the current date; providers must not rewrite
them relative to execution time.

### A — Repair appointment

Audience: a customer booking a home appliance inspection. Services: `S1` Washer
inspection, CNY 80, 30 minutes; `S2` Refrigerator inspection, CNY 120, 45 minutes.
Available slots on 18 November 2026: 09:00 and 14:00 for S1, 11:00 for S2. All
other slots are unavailable. Required contact fields are name, phone and address;
phone must contain 11 digits. There is no payment step. Confirmation must show
service, exact price, date/time and entered contact details. Let the reviewer
simulate one submission failure and retry without retyping the form. Display a
visible local-demo notice. No appointment is actually created.

### B — Release work queue

Audience: a product team preparing a release. The initial records are:

| ID | Task | Owner | Status | Priority | Dependency |
| --- | --- | --- | --- | --- | --- |
| R1 | Keyboard navigation review | Lin | In review | High | None |
| R2 | Empty-state copy | Mei | Open | Medium | None |
| R3 | Export smoke test | Bo | Blocked | High | R1 must be Done |
| R4 | Release notes | Mei | Open | Medium | None |
| R5 | Support handoff | Lin | Done | Low | None |
| R6 | Mobile layout review | Bo | In review | High | None |

Authored note defaults: R2 says "Use plain-language error copy" and R4 says
"Mention offline exports"; other notes are empty. Provide search, owner/status
filters, task details and per-task notes. A reviewer can mark a task Done, but R3
cannot be completed until R1 is Done. Show a clear dependency explanation.
Initial counts are two Open, two In review, one Blocked and one Done; update
counts from actual state. Clearing filters must keep notes. All state changes
are local simulations, not updates to a real tracker.

### C — Expense review

Audience: an operations reviewer. Policy: every claim needs a receipt; claims of
CNY 300 or more require manager approval before reimbursement. Initial records:

| ID | Employee | Item | Amount | Receipt | Manager approval |
| --- | --- | --- | --- | --- | --- |
| E1 | Tao | Taxi | CNY 180 | Present | Not required |
| E2 | Yun | Hotel | CNY 640 | Missing | Pending |
| E3 | Jia | Team meal | CNY 320 | Present | Pending |

Provide a queue, details, approval/return actions and a recorded reason when
returning a claim. E1 is eligible, E2 is blocked by its receipt and approval,
and E3 needs manager approval. Do not invent a receipt, approval or payment.
Managers and reviewers are simulated roles, not real authorization boundaries.
Keep submitted amounts and per-claim notes independent. Display local-demo status.

### D — Support handoff

Audience: an incoming support lead. The source records are:

| ID | Topic | Priority | Owner | State | Confirmed next step |
| --- | --- | --- | --- | --- | --- |
| H1 | Export timeout | High | Nia | Investigating | Collect the customer's failed export ID |
| H2 | Invite expired | Medium | Omar | Waiting | Customer retries the invitation |
| H3 | Keyboard focus | High | Nia | Reproduced | Attach reproduction steps for engineering |
| H4 | Billing question | Low | Omar | Resolved | No action |

Show the open handoff queue, owner filters, details and per-ticket handoff notes.
H4 is resolved and must not inflate the open count of three. No resolution ETA,
refund amount or customer contact details were supplied; show these as unknown
where relevant. A lead can acknowledge a handoff locally. Do not send customer
messages or claim an engineering fix has shipped.

## Twenty stage cases

Each row supplies the operator's next request and the additional acceptance
criteria. The common rules above apply throughout. Do not use a model's narrative
claim of success in place of operating or inspecting the artifact.

### Journey A — Booking proposal

| Case | Input or operator action | Accept only if |
| --- | --- | --- |
| PM-01 | Generate from common instruction + packet A. Operate S1 at 09:00; submit an invalid phone, correct it, simulate failure and retry. | Only supplied slots are offered; invalid phone is identified; contact values survive retry; confirmation matches the selection and remains a demo. |
| PM-02 | From the accepted PM-01 checkpoint: “Rename Washer inspection to Washer diagnosis everywhere. Keep S1, price, duration, slots, layout and behavior unchanged.” | The new name appears in selection, details and confirmation; S1 and all unaffected facts and interactions are preserved. |
| PM-03 | “Prepare a second alternative with availability visible before service details. Keep the existing proposal and all business rules. Explain the tradeoff.” | Two separately identifiable candidates exist; both complete the same task; availability information is usable, and the reviewer can state a reason for choosing one. |
| PM-04 | Select a candidate, save it and hand off a portable interactive HTML or source ZIP. Open the delivered artifact in a separate browser context. | The recipient completes the valid, invalid and retry paths without Canvas authoring access; files/resources resolve; the delivered version is identifiable. |
| PM-05 | On the next day reopen the chosen project: “Change only S2's 11:00 slot to 15:00 on the same date.” Save and redeliver. | The chosen candidate is found without regeneration; only the intended slot changes; the new confirmation and export agree; the earlier version remains distinguishable. |

### Journey B — Release coordination

| Case | Input or operator action | Accept only if |
| --- | --- | --- |
| PM-06 | Generate from common instruction + packet B. Filter Mei's Open tasks; add different notes to R2 and R4; clear filters. | All six records and initial counts are correct; filtering returns R2/R4; notes stay attached to their own tasks after navigation and clearing. |
| PM-07 | “Make the blocked dependency more actionable: link R3's explanation to R1 and return to R3 afterward. Preserve the authored note defaults and filtering behavior.” | R3 cannot be completed early; the dependency link opens R1; after marking R1 Done and returning in the same session, R3 becomes eligible without losing that session's state. |
| PM-08 | Reviewer feedback: “At 390px I cannot distinguish owner and status; prioritize status next to each title. Keep all records and filters.” | The reviewer can identify status and owner without explanation at 390px; primary actions remain reachable; desktop layout and unrelated behavior still work. |
| PM-09 | Save the reviewed proposal. Export it with a brief handoff note listing simulated behavior, dependency rule and remaining integration work. | The recipient operates the dependency and filter flows; the note identifies the exact artifact and does not imply a real tracker connection or completed backend. |
| PM-10 | On the next day reopen the saved project: “Add R7, Documentation review, owner Mei, Open, Medium, no dependency.” | Existing authored records, note defaults and recorded reviewer feedback remain; R7 appears once and participates in filters/counts; the reviewer can locate the earlier six-record version. |

### Journey C — Policy-sensitive review

| Case | Input or operator action | Accept only if |
| --- | --- | --- |
| PM-11 | Generate from common instruction + packet C. Try approving E1, E2 and E3 as the reviewer. | E1 is eligible; E2 cannot bypass either missing prerequisite; E3 requests manager approval; no payment is represented as real. |
| PM-12 | “Add a manager-review view for pending claims, with Approve and Return with reason. A manager decision must not create a missing receipt.” | E3 can become eligible after manager approval; E2 remains blocked without a receipt; return requires and retains a reason for the correct claim. |
| PM-13 | Reviewer feedback: “Show each blocker separately and explain what the employee should do next. Do not change policy or amounts.” | Receipt and approval blockers remain independently visible; E2's explanation does not promise automatic reimbursement; CNY 180/640/320 and threshold 300 are unchanged. |
| PM-14 | Deliver the saved interactive proposal and a short decision table for E1–E3. Exercise it as a recipient. | The table and actual behavior agree for all three records; the simulated role boundary is explicit; no invented permission enforcement or banking integration is claimed. |
| PM-15 | On the next day reopen: “The policy threshold changes to CNY 500, effective for this prototype. Keep receipts and amounts unchanged.” | E3 no longer requires manager approval under the new rule; E2 still needs receipt and approval; policy text and behavior match, with the old policy version identifiable. |

### Journey D — Evidence-preserving handoff

| Case | Input or operator action | Accept only if |
| --- | --- | --- |
| PM-16 | Generate from common instruction + packet D. Filter Nia's open items and review H1/H3. | The open count is three, Nia's open items are H1/H3, and confirmed next steps are preserved; unknown ETAs and absent contact details are not invented. |
| PM-17 | “Add an acknowledgement action with a handoff note, plus a simulated transient failure and retry.” Acknowledge H1 with a note, fail once and retry. | The same note survives failure; acknowledgement occurs once for H1; H3 is unaffected; the result remains explicitly local. |
| PM-18 | Reviewer feedback: “Show unresolved High-priority items before Medium items, retaining owner filtering and per-ticket note entry.” | H1/H3 precede H2 in the unfiltered open queue; H4 remains resolved; filters and per-ticket notes still work at both widths without cross-ticket state leakage. |
| PM-19 | Save and deliver the selected artifact plus a brief describing known facts, open questions and operational limitations. | A recipient can review and acknowledge locally; all open questions stay open, and the document claims neither a shipped fix nor a sent customer message. |
| PM-20 | On the next day reopen: “H2 is now resolved. Preserve the other tickets and their next steps.” Redeliver the updated version. | Open count becomes two, H1/H3 remain actionable, recorded review/handoff notes remain available, and the recipient can distinguish the updated handoff from the prior one. |

## Measures and denominators

Record attempt-level data before aggregation. Keep `failed`, `abandoned`,
`unsupported`, `blocked_by_prior_stage` and `not_run` cases visible. Decide
time/cost caps before a run; an unfinished run at a cap is censored/incomplete
(`abandoned` or `failed`), not a fast success.

### Adoption denominator (`attemptedEligibleStages`)

Define `attemptedEligibleStages` strictly per predeclared journey trial:

- **Included in `attemptedEligibleStages`:** every eligible stage attempt that
  actually started, counting each stage once using its latest `humanDecision`
  within the cap across `accepted_as_is`, `accepted_with_minor_edits`,
  `needs_major_revision`, `rejected`, `failed`, and `abandoned`. **`failed` and
  `abandoned` attempts MUST remain in the adoption denominator
  (`attemptedEligibleStages`)** so crashes, timeouts and mid-task drop-offs are
  never hidden or excluded as non-attempts.
- **Excluded from `attemptedEligibleStages` (reported separately):**
  `unsupported`, `blocked_by_prior_stage`, and `not_run`. Keep their counts
  visible alongside `attemptedEligibleStages` so capability gaps and upstream
  checkpoint failures remain transparent.

| Measure | Definition and reporting boundary |
| --- | --- |
| First usable result | Human acceptance (`accepted_as_is`, reporting `accepted_with_minor_edits` separately) of the first generated artifact in PM-01/06/11/16, before evaluator edits. Report accepted / attempted creation trials (including `failed` and `abandoned`), with `operable`, `modelApproved` and `automaticRepairCalls` reported separately. |
| Final task acceptance | `(accepted_as_is + accepted_with_minor_edits) / attemptedEligibleStages` in each predeclared journey trial. Report `accepted_as_is` and `accepted_with_minor_edits` separately alongside `needs_major_revision`, `rejected`, `failed` and `abandoned`. `failed` and `abandoned` remain in `attemptedEligibleStages`; report `unsupported`, `blocked_by_prior_stage` and `not_run` separately. Retries must not inflate the denominator or hide failures. |
| Complete journey | All five stages accepted (`accepted_as_is` or `accepted_with_minor_edits`) for one journey, including actual next-day continuation. Report completed / started journeys; a missing final stage is incomplete. |
| Time to acceptance | Record `firstVisiblePreviewSeconds` (submission to first visible/saved draft preview), `readySeconds` (submission to the operable result ready for review), `phaseBreakdown` (`planning`, `generationAndRepair`, `modelReview`, `otherOverhead`), total wall time to the accepted version, and active human work time separately. Include waiting/retry time; report incomplete runs separately. An early `firstVisiblePreviewSeconds` improves visibility during waiting without shortening `readySeconds`. Report full journey calendar duration and the required overnight interval separately from stage task time. |
| Cost to acceptance | Actual metered model/tool usage (plus provider-reported per-phase tokens in `phaseBreakdown`) and currency where available, including failed calls and repairs. Unknown cost stays unknown; character-count estimates are not bills. |
| Human revision effort | Number of distinct feedback-and-edit rounds, manual editing minutes and any outside-tool work. Keep automatic repairs in a separate field. |
| Handoff success | Recipient completes the named task with the delivered version and stated dependencies (`operable: true` in the separate context). A download event alone does not count. |
| Return and reuse | Actual next-day reopening, selected-version continuity and successful further editing. In a user pilot, report people and observation window separately from synthetic runs. |

Report per journey, stage, runtime and model route. Start with raw counts and
observed times; set improvement targets from a measured baseline before the next
round. Do not invent a product score or a universal passing percentage from this
small pack. Repeated trials of one brief are not independent users. User retention
and willingness to pay require separate consented longitudinal observations.

Declare whether caps apply to a stage or to cumulative active stages; the required
overnight interval is recorded separately. For comparisons, record prior exposure
to the brief and counterbalance method order where practical so familiarity is
not mistaken for a product improvement.

## Archived real-model baselines and counterexamples

The archived runs below are historical local artifacts under ignored `output/`
(absent from clean repository checkouts, cited as code per
[evidence lifecycle](EVIDENCE.md)). Each is a single recorded run—not a
success-rate benchmark, latency guarantee, or user acceptance verdict—and
demonstrates why `operable`, `modelApproved`, `humanDecision`, timing phases and
`qualityFindings` must stay separated.

1. **Film-night Chinese poster (`0a1ebfb` — factual invention despite `operable: true` and `modelApproved: true`):**
   - Source commit `0a1ebfba918609335ed2748a24d88509b1355f0c`, Copilot `gpt-5.6-sol`, authenticated HTTP native rendering (1 generation, 1 render, 1 model review).
   - Outcome: `operable: true` (1080×1440 editable text; required title, subtitle, date/time, venue, free entry and 60-person cap intact) and `modelApproved: true` (automatic model review approved without flagging unsupported facts), while independent review failed factual fidelity and `humanDecision` remained pending: the output fabricated an unprovided edition number `VOL. 013` (in `VOL. 013 / FRIDAY`, element named `场次编号`) and an unprovided operational rule `请提前15分钟入场` without marking them as example/TBD.
   - Retained as the mandatory M2d factual-fidelity regression case in [product milestones](PRODUCT_MILESTONES.md).
   - Archived local record: `output/milestones/native-quality-baseline/main-0a1ebfb-film-night-160715a4/agent-assessment.zh-CN.md`.

2. **Web closeout live sample (`12d0cb5` — `operable: true` while `modelApproved: false`):**
   - Source commit `12d0cb597963a8d6a06409aa38834ee810a3fd00` (with test-only `currentHead` `ec8137889bc7a222bdeb17f5378cfd0a621e8fbf`), Canvas Web creation, source editing, fresh browser restore and browser download on synthetic booking content using controlled identity and local account model route (OAuth unverified; no desktop, mobile Web optimization, or deployment).
   - Observed metrics & outcome: `firstVisiblePreviewSeconds: 93.7`, `readySeconds: 506.7`, `operable: true` (`status`: `ui-checks-passed-with-generation-warnings` — core Web interactions passed independent browser checks), while `modelApproved: false` (warning `generation_visual_review_failed` on step `review`: visual review did not pass), and `humanDecision: "not_run"`.
   - Archived local record: `output/ci-evidence/web-closeout-live-12d0cb5-20261106/live-summary.json`.

3. **A02 timing and token breakdown (`c23cf3a` — preview vs ready wait and phase cost):**
   - Source commit `c23cf3ae4ec166e5c87f9ebb9f281b49205f86db`, archived analysis of a single run in concurrent CI (not an isolated performance benchmark or acceptance verdict; monetary cost unknown).
   - Observed timing & tokens: `readySeconds: 449.404` total from submission to operable result; `firstVisiblePreviewSeconds: 85.026` for the first saved unapproved draft (followed by `364.378` seconds of remaining wait); `245,188` provider-reported tokens across phases:
     - `planning` (design brief): `1` request, `11.750` seconds (`2.61%` of total elapsed time), `13,032` tokens.
     - `generationAndRepair` (source generation and repair): `4` requests, `252.267` seconds (`56.13%` of total elapsed time), `114,595` tokens.
     - `modelReview` (model review): `6` requests, `149.894` seconds (`33.35%` of total elapsed time), `117,561` tokens.
     - `otherOverhead` (browser, save, UI observation and inter-request intervals): `35.493` seconds (not solely attributable to the browser).
   - Earlier reviews caught real defects across candidates (mobile hierarchy/contrast, undersized mobile filter badge counts, deleted new-form error display), and the final candidate stayed unapproved due to a native `<select>` probe gap (with later tool replay noting a task-title font-size conflict with the design brief). Phase-time reductions therefore require reducing genuine defect round-trips and covering key states earlier rather than disabling review.
   - Archived local record: `output/milestones/core-journey-acceptance/a02-timing-analysis-c23cf3a/analysis.md`.

## Result record and evidence

Use a unique directory such as `output/product-task-evaluation/<run-id>/` and the
[evidence lifecycle](EVIDENCE.md). Retain first output, selected checkpoints,
feedback, screenshots of actual paths, delivered files/hashes and failure records.
Store sanitized shared evidence only through the authorized publication process.
Do not capture API keys, session cookies or unrelated personal/project data.

The following is an unexecuted record template, not sample passing data. One
record represents one stage attempt; references to earlier stages use run IDs.
Add receipt/usage details when available without filling unknown values with zero.
Record structured quality, visual-review, probe-gap or factual-fidelity defects in
`qualityFindings` separately from raw reviewer notes in `feedback`.

```json
{
  "suite": "product-task-evaluation/1",
  "runId": "<unique-run-id>",
  "journeyId": "A",
  "caseId": "PM-01",
  "attempt": 1,
  "inputProvenance": "synthetic-packet-A",
  "inputSha256": null,
  "productCommitOrRelease": null,
  "runtime": null,
  "providerAndModel": null,
  "modelVersion": null,
  "baselineMethod": null,
  "timeCapMinutes": null,
  "costCapAndCurrency": null,
  "startedAt": null,
  "finishedAt": null,
  "firstVisiblePreviewSeconds": null,
  "readySeconds": null,
  "phaseBreakdown": {
    "planning": { "requests": null, "seconds": null, "tokens": null },
    "generationAndRepair": { "requests": null, "seconds": null, "tokens": null },
    "modelReview": { "requests": null, "seconds": null, "tokens": null },
    "otherOverhead": { "seconds": null }
  },
  "priorCheckpointRunId": null,
  "artifactAndRevision": null,
  "firstOutputHash": null,
  "deliveredOutputHash": null,
  "automaticRepairCalls": null,
  "humanRevisionRounds": null,
  "activeHumanMinutes": null,
  "meteredCostAndCurrency": null,
  "reviewerRole": null,
  "reviewerType": null,
  "reviewerTimeZone": null,
  "operable": null,
  "modelApproved": null,
  "humanDecision": "not_run",
  "criteriaResults": [],
  "qualityFindings": [],
  "feedback": [],
  "evidence": [],
  "limitations": []
}
```

Before interpreting a result, confirm that its input and criteria were pinned,
the evidence belongs to the reported version, the reviewer type is accurate,
`operable`, `modelApproved`, and `humanDecision` were recorded independently,
and every required stage has its own outcome. This protocol does not replace
[clean-source local CI](LOCAL_CI.md), actual-merge verification or deployment
checks, and completing the protocol document does not complete M3 or M6.

## Verification tooling

Validate recorded `product-task-evaluation/1` JSON files (for example under
ignored `output/product-task-evaluation/<run-id>/`) and check denominator,
three-state divergence, and timing/token aggregation rules with:

- `node scripts/evaluate_product_tasks.mjs --verify-baselines` — validates the
  three archived baseline regression records above (`0a1ebfb`, `12d0cb5`, and
  `c23cf3a`) and verifies divergence detection and A02 phase breakdowns.
- `node scripts/evaluate_product_tasks.mjs --summarize <record.json> [...]` —
  validates one or more stage-attempt JSON files (each containing a record
  object or array of records) and outputs the aggregated suite summary.
- `node --test scripts/test/evaluate_product_tasks.test.mjs` — runs the unit
  and CLI regression tests for record validation, `reviewerType: "agent"`
  guards, denominator accounting, and baseline checks.

# Product quality milestones

This backlog follows the 2026-11-02 product assessment. A feature existing in
source does not establish that it is deployed or that users accept its results.
Each milestone must pass the local CI gate and be reviewed before its PR is
merged to `main`. Production publication is a separate operation.

Implementation statuses were reconciled against `main`
`527eb910c58229537220d3be6cc6b2db4feafbbe` (Canvas 1.4.1, 2026-11-06; full
9-stage local CI verified through `e39cd3bbd7066c89306b1f73c1e97f4abf352008`, plus
Web validation on `527eb910c58229537220d3be6cc6b2db4feafbbe`).
**Implemented** describes the bounded feature in its section; it does not certify
the enclosing product milestone, live-model quality, human acceptance or deployment.
CI receipts remain tied to their exact source. Subsequent changes and incomplete
actual-merge gates still require complete source and actual-merge validation.

## Retain native editor AI submissions across reload (implemented for Web)

Web Poster and Scene editors save their current document, then retain the exact
AI request in the existing browser submission store before closing. The request
pins its account, project, placement, saved document revision, board/context
revision and document/page/object scope. The readable recovery card names the
original document and scope; whole-document edits are not labeled canvas layout.

Storage failure or a missing retained acknowledgement keeps the editor, goal and
scope available. Once retained, admission or observation errors belong to that
record. Reloading uses its original request identity until admission is confirmed,
then only reads the admitted task. A late source read cannot adopt a different
account or canvas for submission. Native document draft recovery remains separate;
clearing browser site data does not preserve locally retained requests.

Acceptance covers missing acknowledgements and storage failures, plus actual
App/HTTP/PostgreSQL Scene selection and Poster page/document requests. The real
harness loses a response after admission, restarts the runtime and reloads the
browser, replays the exact request, interrupts event reads, and recovers by
keyboard at 540px without additional model execution. Model responses and identity
are controlled fixtures; this does not establish live inference or human
acceptance. Complete clean-source and actual-merge CI gates remain required.
Desktop native AI editing and cross-device request recovery are outside this
milestone.

### Preserve accurate desktop save status (implemented)

The source gate for `c6a0fa7` passed the Web native submission acceptance but
failed after an offline desktop restart: the restored editor was available,
while the saved Canvas incorrectly remained labeled unsaved. SQLite returned
the same snapshot with board metadata in a different object-property order.
The renderer now uses the existing order-independent content comparison when
acknowledging desktop saves. A newer local edit still remains unsaved when an
older receipt arrives. Regression tests reproduce the property-order failure
before the correction; complete source and actual-merge CI remain required.

## Retain submissions and recover their original results (implemented)

Web Home, Canvas creation and Agent edits retain the complete prepared request
before clearing its input. Recovery preserves the original scope, images,
references and request identity; an admitted Agent is observed rather than
created again. Unreadable Home records require an explicit separate-create
choice. Later unsent input survives the earlier submission's acknowledgement.

Desktop prepares requests in SQLite with a fixed model/connection identity.
Completed output is retained before delivery. Home and Canvas Chat distinguish
unstarted requests, saved results and unconfirmed execution. An independent
retry requires a separate action and retains the original record. Delivery,
native resource placement and its receipt commit atomically; retrying delivery
does not restore an artifact the user subsequently deleted. Changed edit targets
retain their result and offer an independent copy.

Desktop autosave merges only changes since that renderer's last snapshot under
the SQLite write lock. Disjoint edits and newly recovered artifacts survive old
renderer saves; conflicting edits stop with a visible error and retain local
input. This is not cross-device synchronization or automatic conflict resolution.

Focused acceptance covers Web recovery in the actual App, desktop transactions
and process restart, and rebuilt Electron/preload/main/SQLite with controlled
HTTP models. The desktop E2E checks keyboard recovery, a 540px viewport,
independent retries with the current model, preserved unsent text, disjoint
changes and another full restart. It is included in the standard E2E command.
Recovered execution also owns its progress and question lifecycle. A controlled
Electron IPC question verifies that the actual App waits for the user's answer
and releases its busy state if recovery stops; this is not live Copilot evidence.
PR #91 passed its clean-source CI and receipt verification before merging.
Its actual merge revision, `401b2e6`, failed the desktop native E2E gate: after
visiting a Poster in another project, reopening the original Scene used a
nonexistent local session ID. The failed receipt and diagnostic trace are retained;
that revision does not have a successful merge gate. A corrective change keeps
the desktop session and project identities in the same React render, including
navigation and recovery. The desktop smoke also checks that both original session
identities survive the round trip. The rebuilt Electron native and submission
recovery suites, seven focused desktop generation tests, Product typecheck and
changed-code lint pass on the correction. Complete source and actual-merge CI
remain required.
Desktop Home same-content deduplication and cross-device recovery remain
separate work; native-editor submission retention is tracked above.
These checks establish recovery
behavior, not live model quality or user acceptance.

## Preserve chat input until an intentional, available submission (implemented)

Canvas chat keeps text while Enter confirms input-method composition, including
the browser key-code 229 compatibility path. Ordinary Enter submits once without
adding a stray newline; Shift+Enter inserts a newline.

The form and keyboard use the same readiness conditions as the send button.
Generation, pending saves, an in-flight save, unavailable project context, sync
errors and active agent work cannot bypass that boundary or clear the draft.
Existing read-only, upload and empty-input guards remain part of the same check.

Acceptance includes actual React/browser composition events and native form
submission, plus the real App and controlled HTTP generation boundary: confirming
composition sends no request, a second prompt stays intact during a held first
generation, and normal generation and scoped editing still work after it completes.
Synthetic browser events do not establish acceptance with every operating-system
input method. Complete clean-source and actual-merge CI remain required.

### Preserve requirements when an edit target is unavailable (implemented)

The chat composer and App submission guard share the same edit-target validation.
Missing artifacts, stale pages or objects, generating or historical versions,
and documents requiring another editor make Send unavailable before submission.
The reason stays visible beside the input even with Options closed and is linked
to the input and Send control for assistive technology. Enter and native form
submission retain the text, images and artifact references. Choosing a valid
target or an explicit creation scope keeps the draft available for intentional
submission; an invalid edit never silently becomes new artifact creation.

Browser acceptance must cover rejected-target input retention and recovery with
actual composer events, plus the actual App/HTTP boundary. Complete clean-source
and actual-merge gates remain required. These checks do not establish live model
output quality or physical-device assistive technology behavior.

### Keep newly queued tasks eligible for a later poll (implemented)

An Agent task committed after the worker samples its poll time remains queued
until a poll at or after its queue timestamp. This prevents an ordinary enqueue
race from stopping the worker with a backwards-time transition rejection. Lease
expiry, concurrent claim locks and state-machine time validation remain intact.
PostgreSQL regression checks cover creation and later queueing across that
boundary, unchanged state during deferral, and exactly one subsequent claim.
Complete clean-source and actual-merge gates remain required.

## M1 — Discover and continue unfinished Web tasks (implemented)

Source implementation and focused acceptance are complete. The PR's local CI
receipt establishes the exact verified commit; this document is not a CI receipt.

- Catalog state comes from durable, tenant/project/board-scoped generation runs.
  Running, interrupted and failed tasks remain visible with zero final artifacts.
- Expired worker leases become interrupted; completed runs stop requesting
  attention. Task activity affects recent ordering and exposes only counts,
  without loading checkpoints, provider configuration or another project's runs.
- Poster and Scene count as artifacts and have working library categories.
- Recovery explains whether the request, checkpoint and page previews are saved.
  Existing ownership and edit authorization still control resume.
- Acceptance: real PostgreSQL, server crash/restart, homepage discovery, reopening,
  checkpoint resume, unchanged saved page bytes, one final artifact, clean reload,
  account/project isolation, browser layout and required local CI.
- Desktop SQLite recovery and cloud continuity need separate acceptance. This
  milestone covers discovery; native rendered covers are tracked separately below.

### Recognizable native Home covers (implemented)

Home renders the first eligible saved Poster or Scene with the same native PNG
renderer as Canvas, including uploaded fonts/images and imported GLBs. Category
filtering, the fallback label and the rendered cover select the same artifact.
Returning users can recognize and reopen saved work without first opening its
editor. A successful older cover does not hide failed or interrupted generation.

Visible cards load previews lazily. Rendering is globally serialized, releases
its temporary native renderer, and caches disposable PNGs by actor, project,
desktop session and immutable artifact revision. Each desktop card reads its own
session's resources; Web reads retain project/revision authorization. No editor
or permanent WebGL surface lives inside the Home card.
Unmounting also closes the queue's IndexedDB connection, including one that
finishes opening after disposal; previously saved PNGs remain available.
An open Home page releases its cache connection when another window requests
deletion. The next cache access reconnects, and the first write on that
connection rebuilds the eviction index from the remaining previews.

Unreadable resources and damaged images show an unavailable preview with a
keyboard-accessible retry outside the card button. Retry renders from the saved
source instead of rereading a damaged cached image. Unavailable local caching
still permits a real preview and explains that it will be recreated next time.

Acceptance covers actual native rendering, visible-only resource reads, revision
changes, mixed-category selection, keyboard open/retry, corrupted and unavailable
cache paths, account/project isolation and narrow layouts. Real App/HTTP/
PostgreSQL and offline Electron/preload/SQLite checks cover saved resources,
navigation and restart. Controlled documents establish fidelity to saved content,
not generated design quality or human acceptance. Clean-source and actual-merge
local gates remain required; this does not add cross-device preview sync.

## M2a — Check native rendering and retain rejected work (implemented)

Configured Web runtimes check generated Poster pages and the Scene default view
through the authenticated native PNG export service before committing a result.
Poster exports use the editor's actual font loading, missing-glyph and text-box
overflow checks. Pixel comparison with the same page/view rendered without
authored objects rejects blank output and fewer than 16 visible authored pixels.
All Poster pages are checked; a Scene check uses its default view at 1024×768.

The source-valid candidate is checkpointed before rendering. One bounded repair
uses that candidate; failed review retains it for resume. Renderer outage,
capacity, cancellation or invalid evidence cannot claim a passed check. A
successful check is reusable only for the same document hash and policy version.
Recovery explicitly identifies a saved native draft. Runtimes without a
configured reviewer retain generation with a visible skipped-check warning;
this includes desktop/local and anonymous generation paths for now.

This is a basic rendering gate. Sixteen visible pixels is a conservative blank
check, not a useful-content or readability threshold. It does not certify
composition, contrast, content accuracy, complete camera framing, occlusion of
individual objects, floor area, adjacency or physical dimensions. Results keep
an explicit quality-review limitation. No live model quality claim follows from
controlled repair and real renderer tests.

## M2b — Review meaningful native results (mechanism implemented; quality validation pending)

Configured Web generation sends each actual native PNG, its candidate document,
the original saved source when present and the original intent/context to the
selected OpenAI-compatible or Copilot provider.
All Poster pages are reviewed sequentially; Scene uses its saved default view.
The review considers visible brief matching, readability, occlusion and framing,
while preserving the user's visual direction. Each complete image has a 12 MiB
encoded budget; over-budget or unsupported image input cannot become approval.

Basic rendering and model quality review have separate progress and evidence.
An old render-only receipt cannot certify model review. A successful quality
receipt binds the candidate, original saved source, brief/context and policy. A rendering repair and up
to two visual repairs have separate budgets and start from the saved candidate.
The repair receives the full bounded review feedback, including later pages.
Rejected feedback is checkpointed privately with the document, brief and policy
hashes. Resume repairs a matching rejection directly; stale feedback is discarded
and the candidate is reviewed again. Each explicit resume gets the same bounded
repair budgets. Feedback is not included in public diagnostics or logs. Model errors,
malformed responses and cancellation retain the draft; they do not trigger a new
generation or fabricate review completion. Provider wrappers preserve account
authorization and Copilot connection-version checks.

Controlled HTTP model tests with real browser PNGs verify wrong-subject repair
and every-page coverage. Real PostgreSQL tests cover a model outage, runtime
restart, final commit failure and reuse of matching approval without another model
request. These tests establish the mechanism, not live model design quality.
Representative live-model tasks and human acceptance remain required before this
quality milestone is complete. A model approval is explicitly not human
acceptance, factual verification, floor-area measurement or engineering approval.

## M2c — Continue rejected native drafts by hand (implemented)

Stopped Web native tasks with a source-valid saved candidate offer **Open saved
draft** to the initiating project editor. The action creates one immutable
editable revision and opens the existing native editor without a model call.
It preserves failed/pending checks and explicitly labels the result **Saved for
manual editing**. Task completion means the draft is placed, not quality approval.

The existing generation lease and native placement transaction serialize resume,
takeover and retries. Current edit authorization is rechecked at commit; another
actor cannot take over a private generation. A failed commit retains the source,
and the original receipt remains immutable after later manual edits. Responses
contain the saved artifact and public progress, never the complete checkpoint.

Acceptance includes real PostgreSQL renderer/model-review outage and restart,
commit failure, duplicate requests, active ownership, revoked permission,
read-only tokens, and actual browser/native-editor save and reload. Complete
source and merged-commit local gates remain required. This does not add desktop
cloud recovery or certify the rejected draft's quality.

## M2d — Preserve supplied facts (mechanism implemented; quality validation pending)

Native generation, scoped edits and image review share a factual-fidelity policy.
An explicit user correction takes precedence; unrelated source facts and exact
required copy remain intact. Visual invention and creative copy remain allowed.
Unknown prices, schedules, edition numbers, contact details and operating rules
must not become asserted facts. Explicit fictional/demo briefs permit invention
within their stated scope and context.

The reviewer checks every visible factual assertion, including footers and small
labels. The candidate is labeled as material under review, never corroboration
for its own additions. Saved-source variants send their immutable original
document separately to both editing and review; repairs retain that reference
even when the candidate contains rejected text. Direct local edits use the
original pinned document. Full text budgets include both documents and reject
oversized input without silently truncating the source.

Quality policy `native-generation-quality/3` invalidates old approvals. Changing
the original source also invalidates approval and rejection hashes. Re-review
starts from the saved candidate; a policy change alone does not regenerate it.
PostgreSQL recovery retains the pinned original even if its current head changes.

Rendering feedback includes measured horizontal/vertical overflow flags as well
as required height. This lets repairs target right-aligned negative tracking
instead of repeatedly shrinking text for a horizontal defect. Focused repairs
preserve unaffected facts, palette and layout. Render policy
`native-generation-render/2` remeasures old candidates before reusing diagnostics;
the actual overflow checks and repair-attempt limits are unchanged.

Transport and state-machine tests establish rule delivery and recovery, not
universal factual correctness. Live model checks must include the earlier
film-night unsupported edition/entry-rule case, fresh generation, fictional
content, source-based variants and explicit corrections. Human acceptance remains
separate. Complete clean-source and actual-merge local gates remain required.

### Preserve inspection feedback during native operation repair (mechanism implemented; quality validation pending)

When a render or visual repair produces invalid operations, its bounded validation
retry retains the specific inspection feedback and focused-edit constraints. The
durable candidate and rejection remain intact until a valid repair is inspected.
The existing validation/render/quality budgets and failure behavior are unchanged.

A same-process validation retry also receives the unapplied operation proposal,
including malformed JSON, as explicitly untrusted reference data. This lets the
model correct its previous attempt instead of reconstructing it from an error
code alone. The proposal is held outside serializable error metadata, is never
added to saved documents or checkpoints, and is cleared after a valid candidate.
Oversized proposals are explicitly omitted within the existing complete prompt
budget; the pinned document is never truncated to make room. Scope, resource and
factual-source checks still apply to every corrected batch.

For a retained, parseable operation array that fits beside the complete pinned
source, validation repair requires indexed replacements. The model supplies only
the original slots that need correction, and the host preserves all other
operations exactly. Replacements can remove or split an invalid operation; unique
ordered indices, the final operation count and serialized size remain bounded.
The host validates and authorizes the reconstructed complete batch before any
resource upload. Malformed JSON and omitted proposals retain complete-batch
correction. This does not make the rejected proposal a factual source or widen
the allowed edit scope. Real-model repair must still be inspected for unnecessarily
changed slots and visual regressions.

Scene prompts explain directional lux versus point/spot candela, the absence of
distance attenuation for directional lights, and the built-in product stage's
lighting/exposure starting values. Overexposure repairs target lighting before
changing correct materials. These are authoring instructions, not clamps on saved
documents or a guarantee of generated quality. Quality-object prompts also expose
the compiler's part, distinct-material and triangle limits, including how material
overrides count, and instruct the model to split large compositions while retaining
their required detail. Triangle planning uses the compiler's actual allocation
calculation: 2,028 per rounded box and 3,968 per sphere; the per-object triangle
limit allows 24 rounded boxes even though the part limit is 32. Whole-scene
triangle, node and asset-byte limits still apply across the split objects.
Known geometry and budget failures supply fixed repair
guidance, including the rounded-box radius/thickness constraint; raw validator
messages, object names and IDs are not forwarded. Real-model PNG inspection remains
required, separately from transport and state-machine regression tests.

Scene-wide lighting failures retain a typed budget identity and return specific
guidance for the four-light/one-shadow limit, instead of asking the model to split
geometry or simplify materials. Creation prompts include that same limit. The
engine still rejects excess lights atomically before staging generated resources;
the limits, document format and validation retry budget are unchanged.

Newly compiled wood assets use periodic anisotropic grain with subtle normal
relief, instead of a dominant evenly repeated stripe. Woven assets preserve
thread/interstice albedo contrast under mip filtering so fitted product views
retain the material detail. Existing immutable GLBs are not regenerated or
reinterpreted. Regression checks detect the observed stripe-frequency and
minified-contrast failures; they do not certify natural appearance. A controlled
texture-only render retains the exact geometry, UVs, PBR factors, lights and
camera, followed by separate real-model review and fresh-generation validation.

Requested recesses and openings require real empty space and surface depth, not
smaller plates stacked on solid boxes. Quality-object instructions describe an
open shell and inset surfaces; the reviewer checks visible depth relationships
and cross-checks modeled mesh bounds with current node/ancestor transforms,
instead of trusting object names such as "recessed". Bounds alone do not prove
an opening, and modeled coordinates do not certify physical dimensions. This follows a recorded
speaker whose protruding grille was incorrectly approved. Policy version 3
rechecks cached version 2 approvals against the saved candidate. These instructions
do not establish geometric correctness by themselves: retain the false-positive
PNG and GLB, re-review it with the real model, and inspect fresh generation and
surface bounds before accepting the change.

Native Scene edit prompts also receive bounded appearance facts extracted from
the pinned and original GLBs through the host's authorized resource reader.
Resource hashes, lengths, media types and imported metadata are verified before
the model sees base color factors, sRGB equivalents, roughness, metalness,
texture-presence flags and each mesh primitive's material assignment. Existing
node/component material overrides remain authoritative. Missing readers and
omitted records are explicit unknowns; failed reads stop inference. Cancellation
does not wait indefinitely for an unresponsive resource reader.

These facts describe base material factors, not rendered pixel colors or an
inferred texture preset. Edits should retain immutable resources when their
appearance cannot be reproduced; explicit recoloring remains supported within
the selected scope. OpenAI Responses/Chat and Copilot tests cover transport,
scoped recoloring, integrity failures and cancellation. Real PostgreSQL checks
cover generated-resource repair and source-version variants, including restart
and immutable resource retention. Real-model repeated-edit and rendered review
remain required; this mechanism alone does not establish that color drift is
eliminated or certify the quality of arbitrary imported textures.

## M3 — Complete one valuable creation journey

Initial product hypothesis: product managers and small teams turn requirements
and references into editable interaction proposals. Validate requirements and
reference input → alternatives → selection → local revision → review → final
handoff. Make capabilities, account requirements, language and errors consistent.
Do not present every experimental output as equally mature.

The [product task evaluation pack](PRODUCT_TASK_EVALUATION.md) defines four
synthetic journeys and twenty stage cases with pinned inputs, human acceptance
criteria, recipient handoff and next-day continuation. It is preparation for live
model and target-user trials, not evidence that these journeys already pass.

### Try an authored interactive example before model setup (implemented)

Home offers a clearly labeled running-App example without requiring a model
connection. It uses fictional data and demonstrates frontend interaction only:
changing a weekly goal and starting/ending a demonstration run. It does not
create an account artifact, record exercise or imply backend functionality.
Closing resets the example; the original requirement and reference images stay
in the composer. Empty workspaces show a prominent entry, while returning users
get a compact entry that preserves the six-card desktop overview.

The lazy native dialog uses the existing opaque HTML sandbox and recoverable
module loading. Modal hosts can opt into Escape forwarding; consumed or
scripted keys do not trigger it, and both sandbox boundaries retain their
window/channel checks. Default previews and standalone exports do not forward
Escape. A download contains the original authored HTML and remains interactive
offline. Load, preview and download failures remain visible and dismissible.

Acceptance covers keyboard entry/exit, native modal background isolation, focus
return, prompt/image preservation, narrow layouts, preview reload, late module
completion and offline export. Real App/HTTP/PostgreSQL and rebuilt offline
Electron checks must confirm unchanged saved works and the original model
requirement for real creation. Clean-source and actual-merge CI remain required.
This example demonstrates the supported output type; it does not establish
generated quality, improved activation or user acceptance.


### Personal native version review (implemented)

Web and offline Desktop expose a personal decision for a saved Poster or Scene:
ready, needs changes with a reason, or withdrawn. Each record binds the user,
artifact, immutable revision and saved content hash. New revisions start without
a decision. Old decisions remain stored, and exact retries do not duplicate them.
The record does not change artifact contents, model checks or publication rights.

The editor requires a clean saved checkpoint and blocks editing during submission.
The client preserves the exact request after an uncertain response and refreshes
the current personal decision after a replay. Unconfirmed submissions and conflicts
are labeled explicitly; an earlier decision is shown only as the last read state.
Web writes require an interactive
project editor, with permission rechecked inside the database transaction.
API/service identities cannot submit human decisions.

Desktop records stay on the device and use a local reviewer namespace. Signing
in selects a distinct local identity; it never reassigns earlier offline decisions
or asserts that they were made by a verified Google account. Switching accounts
cannot read or change the other local reviewer's decisions. Records do not enter
snapshot-only cloud synchronization. PostgreSQL migration 44 and Desktop schema 5
are additive; no production migration has been run for this milestone.

Acceptance requires contract and real PostgreSQL concurrency/restart/rollback/
permission coverage, Desktop migration/restart/account isolation, actual editor
interaction, real App/HTTP persistence, and offline Electron/main/preload checks.
Clean-source and actual-merge gates are required before completion. Implementation
tests do not establish human adoption or the quality of generated results.

### Review saved HTML App versions (implemented for Web)

Web version history adds a personal decision for the selected immutable HTML App
revision, next to its preview and exports. The decision binds the account,
project, artifact, revision and canonical content hash. New versions begin
unreviewed; changing the selected version or account starts a fresh review form.
A submitted decision can still finish for its original version after navigation.

The App route shares the existing append-only decision, exact-retry and current
permission checks while keeping separate App and native source-kind allowlists.
An additive PostgreSQL migration retains existing native decisions and source
foreign keys. Review records do not modify authored content, model checks or
team release permissions. Desktop App snapshots do not yet provide this immutable
version-history contract; this feature is Web-only.

Focused contract and real PostgreSQL checks cover migration preservation,
concurrent exact retries, account isolation, restart and revoked permissions.
Browser regression operates the selected version's preview, checks export targets,
delays reads and writes across version/account switches, and submits by keyboard
at 390px. The actual App/HTTP/PostgreSQL acceptance downloads and reopens HTML,
saves a new unreviewed source version, preserves old previews/exports, switches
accounts and withdraws a decision after runtime/browser restart. Authored HTML
and account identities are controlled fixtures; no model inference is claimed.
The panel reminds users to inspect the selected version's Preview because the
canvas may still show a different version. The acceptance script is included in
`test:e2e`. Complete source and actual-merge gates remain required. These checks
do not establish live-model quality or real-user acceptance.

### Keep model connection attempts with their initiating account and dialog (implemented)

The browser model client invalidates its cached account connection on an actor
change, including direct account switches and sign-out/sign-in cycles. An older
read, probe, save or removal cannot repopulate or clear the next account's cache,
return its settings as current, or invoke its client provider-switch callback.
Repeated renders of the same account retain active requests and connection state.
Within one account, late reads, probes and mutation receipts also cannot restore
an older cached connection over a newer save or removal.
Server authentication, a fresh connection probe on save and optimistic version
checks remain the write boundary.

Each opening of model settings has a fresh draft and verification state. Loading,
testing and saving lock the editable connection fields. Closing remains available;
late results cannot overwrite a reopened draft, notify its parent of a save, or
start a delayed client-side Copilot deactivation. A submitted account save may
still commit and update that account's selected provider on the server. The dialog
explains that submitted changes may continue; reopening reads persisted settings
rather than claiming cancellation.

Acceptance covers reordered account reads/writes and a local HTTP/browser scenario
with held probes and saves, close/reopen, exact-input locking, changed-draft
retesting, valid saving, provider deactivation and narrow layout. Fixture responses
do not establish live credentials, OAuth, provider availability or production
deployment. Clean-source and actual-merge local gates remain required.

### Recover unloaded product surfaces (implemented)

An import failure for the workspace, account/model settings, shared page or
native editor/preview shows an explicit recovery notice while the parent remains
mounted. The workspace can return home; settings can close, including while they
are loading. A late module response cannot reopen a dismissed settings dialog.

Browsers retain failed module requests for the current document. Recovery uses
an explicit **重新加载页面** action, with the possible loss of unsaved changes
explained beforehand. It does not silently reload or offer an ineffective
in-place import retry. Existing unload protection stays mounted, and diagnostic
errors remain in the browser console. Successful imports remain cached.

Browser acceptance blocks actual module HTTP requests, exercises explicit reload
and recovery, verifies current input remains before reload/dismissal, and checks
the actual App workspace/settings entry points. This handles on-demand module
loading; it neither proves the cause of the earlier intermittent transport
failure nor certifies the entire creation journey. Complete source and merged
gates remain required.

### Distinguish ready drafts from generation warnings (implemented)

Native results with all four recorded checks complete and only a human-review
reminder show **Ready for your review**. The reminder remains visible separately
from warnings and does not record or imply the user's acceptance. A model-review
notice without its completed checks cannot claim a passed review.

Progress projections, completed chat history and reloaded work use one terminal
state rule. Real limitations and skipped work retain warnings; failed and pending
checks remain stopped or incomplete. Manual takeover stays **Saved for manual
editing** with its unfinished checks. A cached display label cannot override the
recorded task outcome.

Acceptance covers missing/failed/skipped/active checks, mixed warnings, manual
takeover, reducer completion and restored history, plus the actual App's keyboard
disclosure and narrow-layout/reload behavior with recorded-progress fixtures.
The native-artifact and recovery acceptance scripts additionally check terminal
review notices through real HTTP generation, PostgreSQL persistence and browser
reload, including retained failed checks after manual takeover. Their controlled
models do not establish live model quality or human acceptance.
Complete source and actual-merge local gates remain required.

### Native variants from saved sources (implemented for Web)

Web **2 variants** starts Poster and Scene alternatives from the selected saved
revision with independent artifact identities and selected model routes. The
source document and Project context are pinned before inference. Existing pages,
layers, image/font resources and imported GLBs are available to the model's native
operations; new unbound resource hashes cannot be invented by generation.

The production PNG review resolves authorized source bytes and checks every
Poster page or the saved Scene view, including imported-only geometry. Final
placement atomically retains its own resource manifest and immutable source/model
lineage. Restart, retry and manual takeover retain the same source; updating the
original head does not replace the pinned version. Public mutation bodies cannot
forge generation lineage, and current write permission is rechecked at commit.
Canvas reserves the generated card dimensions even when the source placement is
resized, so both alternatives remain visible and their editor buttons reachable.

Acceptance covers real resource admission, PostgreSQL, model HTTP, renderer HTTP
and actual App variant creation, loaded previews, non-overlap and reopening.
Controlled models establish protocol
and persistence behavior, not live model diversity, design quality or human
acceptance. Source and actual-merge local CI gates remain required. This does not
add native variants to Desktop or generate new image/font/GLB bytes.

## M4 — Broaden executable tasks and professional handoff

### Personal local Image workflows (implemented for Web; full merge gate pending)

Signed-in users can upload an image and run crop, adjustments and non-generative
expansion without connecting a model. Local Image recipes no longer hit the
blanket personal-model rejection. Generate mode, prompts (including connected
instructions) and generative fill still fail before provider calls or recovery
of a prior output; no service-model fallback is introduced.

Image revision writes receive the current block execution, so cached executors
cannot reuse an earlier run's authority. The active lease, cancellation and
current project editing membership are checked and held in the same transaction
as the image revision, bytes and idempotency record. Unit regression and actual
PostgreSQL checks pass for disconnected accounts, source lineage, restart,
revocation, cancellation and membership locking through image commit. Actual
App/HTTP/PostgreSQL acceptance passes for UI upload, crop, keyboard adjustment,
local expansion, preview, download/reopen, restart and keyboard download at
540px. Source-edit nodes list the configured edits without displaying unused
generation size, quality or format as output specifications. Full source/merge
gates remain required. Controlled identity and raster
fixtures do not establish live OAuth or generated image quality.

Visual review during reintegration found that expansion exposed discarded source
pixels despite passing dimension/download checks. New recipes clip the source
before adjustments and expansion. Edge fill repeats the edited boundary pixels
and corners; transparent fill leaves the added area empty. Browser acceptance
also samples the actual SVG pixels for both modes. New revisions record image
workflow tool version 1.0.1; existing immutable results are not rewritten.
The real App/HTTP/PostgreSQL acceptance passes with the revised materializer,
including saved SVG pixels, maximum expansion, transparent and translucent input,
reopening after restart and keyboard download at 540px. Visual review checks the
displayed preview; scaled pixel sweeps include crop joins and reject both gaps and
overlapping alpha. These are controlled raster fixtures. Complete source and
actual-merge gates remain required.

Personal AI List/Table now resolve the current account connection for each block,
using OpenAI Responses/Chat Completions structured output or an isolated Copilot
submission tool. Validators preserve supplied table columns and non-empty manual
cells, bound output size, and reject fabricated source URLs. Personal tables use
supplied context only; Web search remains explicitly unavailable. Account routes
do not advertise service models or unsupported image generation. Manual blocks,
history and cancellation do not require a connected model.

Connection changes and cancellation reject late responses. Personal block output
commits lock current project editing membership along with their event, projection
and outbox writes; explicit permission rejection becomes a durable block failure
without stopping other runs. Controlled HTTP model fixtures and real PostgreSQL
tests cover two accounts, both OpenAI protocols, durable List→Table output,
disconnect/replacement, cancellation and competing membership demotion. Copilot
tests cover isolated structured submission, permissions and cleanup. Actual App
acceptance traverses the real HTTP/account/runtime/PostgreSQL pipeline, edits a
List prompt, downloads CSV, reopens persisted output after runtime restart, and
cancels runs while model discovery and the research-source catalog separately
return 503. Workflow deep links open the requested workspace. Both optional
catalogs load independently, so their errors retain graph/history access and
cancellation; failed catalog choices are cleared and the error stays explicit.
Run restoration and status updates retain measured graph-node dimensions, so
local layout does not disappear while durable task state changes.
Transient run or history reads retain the remembered run and show an explicit
retry action. New execution and editing wait until the previous run's state is
known. Only a confirmed missing primary run clears its exact cached identifier;
a delayed missing response cannot clear a newer run. Restoration is scoped to
the selected graph, so late history cannot replace another graph's run controls.
Acceptance additionally injects primary-run and event-history failures, recovers
through the retry action and reload without model execution, and holds a real
run response across graph selection. The narrow floating inspector resets its
inherited grid placement so recovery controls stay visible; acceptance checks
the retry action after loading directly at 540px and activates it by keyboard.
On phones, **Run status** opens the inspector without selecting a block, so
readers can see events and editors can cancel a running workflow. Failed
restoration opens the retry action automatically. Escape returns focus to
the status button. Controlled browser acceptance passes; complete source and
actual-merge gates remain required.
Live-update follow-up passes focused validation: temporary status/event read failures keep
the last received state visible and retry with backoff. Event polling continues
until it reaches the selected run's known durable sequence, even when a separate
family read observes completion first. Older selected-run snapshots cannot
overwrite newer ones. Delayed-update notices belong to the current visit, so a
fresh read of a completed run does not revive an earlier warning. Branch selection
uses the scoped history-recovery path, clears the previous events/comparison,
and retains retry after a failed read. Late selection responses cannot populate
another branch or graph; selection is locked during an admitted run action.
Two browser ordering cases, seven history-loader cases, Product types and the
actual-App HTTP fault scenario pass. The latter reaches the final durable event
after a temporary live-read failure, using four controlled model calls and no
uncaught browser errors. Full clean-source and actual-merge gates remain pending.
This script runs in the standard E2E gate. These checks do not
establish live model output quality or Copilot entitlement. Full source and
actual-merge gates remain required.

### Clear native save and export actions (implemented)

Canvas supplies one visible version-save action for embedded Poster and Scene
editors. Native packages retain their default toolbar action for other hosts;
keyboard and imperative saves continue through the same authorized save port.
Native **导出当前内容** includes open edits and pending imported resources without
creating a version. **导出已保存版本** remains pinned to the saved revision, with
its existing unsaved-edit notice. Local draft recovery and all native formats
remain available. Browser acceptance inspects actual downloaded native packages,
unchanged saved pins, keyboard save and its settled status, read-only behavior,
and visible save/export actions at 540px. Actual HTTP/PostgreSQL/renderer and
rebuilt offline Electron/SQLite acceptance also pass with controlled account/model
fixtures. These checks do not establish live inference or human acceptance;
full source and merge gates remain required.

The workspace badge names canvas persistence separately from open App, Poster
and Scene edits. **Editor unsaved** can coexist with **Canvas saved**, **Canvas
save failed** or **Canvas offline**; it does not imply cloud synchronization.
Saving or resetting the editor clears its draft indication only. Closing an
editor hides its indication while retaining the existing local recovery flow.
Native notifications belong to the current editor session, including when the
same placement is reopened; delayed callbacks cannot relabel a newer editor.
Compact screens retain the editor's existing in-body save status.

Inventory account/provider support before adding workflow adapters. Expose useful
task templates and explicit prerequisites. Research/browser/image operations
need execution, provenance, permission and recovery tests. Office exports need
real document workflows and compatible editing, not just format support.

## M5 — Preserve long-term work

Validate desktop persistence, cross-device continuity, project memory retrieval,
external references, collaboration and permission-aware context. Keep source
documents and decisions connected to subsequent edits. Avoid silently treating
local work as cloud-synced.

## M6 — Measure accepted value

Record task acceptance, time/cost to an accepted result, revision rounds, handoff
usage and repeat editing with appropriate privacy boundaries. Run representative
tasks repeatedly and pilot real projects with target users. Activation, retention
and willingness to pay cannot be verified solely by repository tests.

Use the [evaluation protocol and result record](PRODUCT_TASK_EVALUATION.md) to
keep engineering operability (`operable`), automatic review (`modelApproved`)
and target-user adoption (`humanDecision`) separate, alongside first-result
quality, final acceptance, elapsed time, cost, human revision effort and actual
reuse. Preserve `failed` and `abandoned` attempts in `attemptedEligibleStages`,
and do not treat correlated stages or repeated synthetic trials as independent
users.

The backlog covers observed gaps; it is not evidence that every competitor
feature should be implemented. Reorder based on failed acceptance criteria and
real user outcomes. Keep unresolved validation and external dependencies explicit.

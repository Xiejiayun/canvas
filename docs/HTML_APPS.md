# Native HTML Apps

New Web and Mobile App requests generate native HTML/CSS/JavaScript source. The source files are the saved artifact, not an attachment to a generated node graph. Existing UI-node prototypes and the Service booking / Work items reference examples remain editable in their original representation.

## Create and edit

Describe the App in the home composer or create a Web/Mobile artifact in a workspace. The model returns an entrypoint and a portable file tree. Canvas displays that entrypoint in a sandboxed browser viewport. Use **Interact with …** to operate the App on the Canvas, or open **Preview**.

The home composer infers the initial Web/Mobile viewport from the requested deliverable. A website stays on the Web preset when its requirements include phone-number fields or mobile responsiveness. Explicit mobile Apps and mobile page designs start on the Mobile preset; Preview can switch between desktop and mobile widths.

Choose **Auto**, **Design** or **Prototype** for the requested deliverable. Auto defaults new Web/Mobile Apps to interactive prototypes; the model cannot downgrade that choice to a static design because the request describes its visual style or says "design an App". Choose Design explicitly for static page designs focused on content and composition. Prototype requires working journeys and state changes. Existing HTML edits retain their purpose unless explicitly switched; legacy Apps are treated as prototypes. To add interactions to an existing Design, select that App, choose Prototype for both the prompt scope and App output, and describe the flows to implement. Changing the output selector alone does not modify existing source. Purpose and visual style are independent: both purposes can use any suitable design direction.

Use **Attach image** or paste an image into the prompt. Choose **Design reference** to guide composition, typography and visual hierarchy, or **Use in App** to include the actual image in the page. The model receives image inputs, not just filenames or URLs. Reference screenshots are not pasted into the generated product. Page assets are optimized before upload and retained in canonical source, so preview and exported HTML do not depend on a private image URL. Up to four images can be attached; raw inputs are validated against their actual format and dimensions. Durable project generation resolves pinned image revisions under the authenticated project and actor. Local desktop sessions send validated image inputs through the separate account/local generation route.

Project image uploads retry once after a lost connection using the same bytes and idempotency key. A committed retry returns the original revision and creation time, including when duplicate requests arrive concurrently. Changed content or filenames under that key remain conflicts. Server rejections and malformed successful responses are not automatically retried; a second transport failure remains visible in the composer. This recovery applies to the current upload attempt, not a new attachment after reloading the page.

When attaching multiple images, each confirmed image stays in the composer if a later image fails. The error identifies the unfinished file and asks for the remaining images again. The combined 6 MiB limit is checked after image normalization and before upload, so a rejected excess image is not saved to the project. Changing projects or leaving the composer still prevents pending uploads from modifying the new destination.

An Image workflow result connected to App instructions now supplies the real image as a page asset. Large workflow images must fit the portable App image budget; oversize images are rejected before model generation with a resize/compression instruction.

Select the App, then choose **Edit App** in the Canvas toolbar. In **Content**, click text directly in the App or select it from **Page content** to change the text, color, background, font size, alignment and bold formatting. Choose **Save changes** to update the Canvas. **Reset edits** discards unsaved changes. Undo and Redo change the revision displayed on the Canvas without overwriting the latest saved revision.

In the inline editor, tabs and navigation remain interactive so you can reach text on other pages. **Preview** in the editor header toggles an embedded preview while keeping the current source selection, scroll position and undo history. On short screens, scroll within the editor to reach the fields and save controls. **Back to canvas** exits editing after you save or reset your changes. Switching between the Canvas and Workflow views retains the draft. Text created at runtime by JavaScript can be changed through **Source** or **Ask Canvas**. Text with inline markup is edited in separate text runs so links, emphasis and other child elements remain intact. Content editing does not convert the App into a node graph.

**Source** retains the full file editor: choose a file, edit it, then select **Save source**. **Settings** contains device frames, Canvas viewport controls and downloads. Desktop/Mobile controls change the viewport; they do not rewrite responsive CSS. For AI changes, select the entire prototype and describe the change.

The renderer supports ordinary browser layout, inline SVG, local stylesheets and CSS imports, classic JavaScript, local JavaScript modules, and local source resources. Relative HTML links navigate within the App. Bitmap images and fonts can be embedded as data URLs. Files requiring a compiler, such as JSX/TypeScript, or npm dependencies must be compiled to browser source first; Canvas does not claim to run a package build for these documents.

During new Copilot Web/Mobile generation, Canvas can show the planned pages immediately and replace each placeholder with its validated page preview as it becomes ready. Completed previews remain visible while later pages are being created, and remain available if generation stops. These are temporary previews; the complete App is saved once final generation succeeds. Each preview refers to a distinct HTML entrypoint, so a single-page App is shown as one page rather than treating its scripts or stylesheets as additional pages.

## Design and rendered review

Generation includes a concrete visual direction and content hierarchy instead of prescribing one generic dashboard layout. Optional portable Inter and Newsreader fonts and Lucide outline icons are supplied with redistribution notices; only referenced assets are added. The App chooses its own composition, palette and typography.

The icon catalog includes the full canonical Lucide set from the pinned asset snapshot, with the earlier `filter` name retained for existing Apps. Generation receives a concise shortlist grouped by purpose; Copilot can search every exact name in `/workspace/icon-catalog.txt` using its native file tools. Responses/Chat providers receive the full name list during design planning and carry their selected names in the brief, without repeating the list during source generation or review. Planning records where icons aid recognition and how their style, labels and states fit the App. Rendered review checks semantics, consistency, alignment, contrast and state changes without imposing an icon-count target. Tinted icons use local SVG CSS masks with `currentColor`; literal alternate-state URLs are materialized before preview and export. The full catalog is never copied into each App, and each referenced SVG still counts toward the existing file/byte limits.

To refresh or check the checked-in geometry against the installed Lucide snapshot, run `node scripts/generate_html_design_icons.mjs` or add `--check`. The generator validates static SVG geometry and preserves license provenance; it does not execute icon modules.

The optional media catalog provides 32 fixed avatar specimens from the CC0 DiceBear Notionists, Open Peeps, Initials and Identicon styles, plus six original CC0 Open Peeps illustrations. Use avatars for people and illustrations where introductions, guidance or empty states benefit from them. They do not replace subject-specific product, food or property photos. Choose assets that fit the user's direction; no decoration quota or default illustration style is imposed. For a real photo, attach it with **Use in App**.

Responses and Chat providers receive exact available media paths during design planning and source generation. Copilot can search `/workspace/asset-catalog.txt` with native `grep/view` for names, descriptions and keywords. Only metadata enters model text context. For example, reference `canvas-assets/avatars/notionists-01.svg` or `canvas-assets/illustrations/open-peeps/sitting-relaxed.svg` in an image; use the appropriate relative prefix from a nested page or stylesheet. Paths must be literal, including alternate states. Canvas adds only referenced SVGs and their family-specific notices before preview, validation, saving and export. Existing authored assets and earlier `canvas-assets/LICENSES.txt` bytes remain intact during edits, and new library notices are added separately. Every included SVG and notice counts toward the existing 64-file / 2 MiB source budget; the complete catalog stays outside the App.

Media source snapshots and provenance live under `packages/product-runtime/assets/html-design/media/`. Run `node scripts/generate_html_design_media.mjs --check` to verify the pinned DiceBear core 9.4.3 / style 9.4.2 output, original illustration hashes and generated catalog, or omit `--check` to regenerate from the fixed inputs. DiceBear is a build-time dependency; generated Apps need no package installation, image-generation service or remote asset connection. The complete library notices travel with the selected assets in HTML and source ZIP exports.

Before source creation, the model records the audience, primary task, hierarchy, visual direction, responsive strategy, critical states and resolved purpose. Design work then plans each page's goal, actual copy/content and composition. Each planned HTML entrypoint must be present and independently reviewed. Review compares product fit, information density, visual expression and craft with the request and page plan. Design drafts may contain static presentational controls; they do not need simulated transactions to count as complete page designs.

With the configured hosted browser runner, Copilot sees actual desktop and mobile screenshots through `inspect_canvas_app`. Compatible Responses/Chat models receive screenshots during a separate visual review and refinement loop. Desktop local models use a hidden, isolated Electron inspection window. Each HTML entrypoint is checked at 1280 and 390 CSS pixels. Interactive prototype pages with active controls require a click or keypress with a verified outcome in the primary flow, including relevant intermediate states and return/reopen behavior. Controlled probes support `click`, `fill`, `select` and `press`. Use `fill` for editable text inputs/textareas and `select` for an enabled native single-select, matching an existing enabled option by its exact `value` (including an empty value), not its label. Options hidden by the hidden attribute or CSS display: none on the option or its group are rejected before changing the selection or dispatching events. Custom dropdowns require their actual click/keyboard flow. Selecting a field alone does not establish a completed task: assert the saved result, affected list or total after a click/keypress. Probes can specify `expect: { selector, state, value? }` with visible, hidden, text or value states. The expected result must become true after the action; an already-satisfied assertion, input filling alone or successful click dispatch does not establish a working flow. Model review must relate those results to the requested task, including affected lists and totals, rather than substituting an unrelated privacy toggle or generic toast. Screenshots are captured after each probe. Source changes invalidate prior evidence. A screenshot-only recheck cannot erase a failed interaction on unchanged source. A browser-runner outage is reported as unavailable review, rather than repeatedly regenerating otherwise valid source. Deploy the product and browser runner together when updating the inspection protocol; an older runner's unverified response cannot satisfy the outcome check.

Every Prototype App needs at least one verified primary interaction, even when inspection finds no active controls. Static help or information pages are allowed alongside working flows. Invalid expectations that are already true before an action can be corrected on the same source; actual failed interactions remain blocking until rechecked successfully.

Responses/Chat review prioritizes successful task completion within the eight-action inspection limit. If the first batch misses a critical result/edit state or uses an invalid expectation, the reviewer can request one additional batch on the unchanged source. Each viewport and batch opens a fresh page, so it must include its own setup. The final assessment cannot request further actions. Earlier real failures remain blocking even if a later batch passes; invalid assertions can be corrected without rewriting the App. Invalid reviewer output is reported as unavailable review and retains the draft rather than spending another source-generation attempt. This does not certify untested states or change Copilot's tool-driven review flow.

After saving a valid HTML draft, Responses/Chat automatic repairs return complete contents only for changed or new files, plus explicit deleted paths and the saved source hash. Canvas retains omitted files byte-for-byte, reconstructs the complete source, materializes newly referenced managed assets, and runs the existing source and edit-scope checks before saving or publishing another preview. Review still receives the complete reconstructed source and current browser evidence. Stale, invalid or ineffective repairs cannot replace the last valid draft; exhausted retries retain it with a warning. Initial generation and repairs without a valid saved draft still request a complete artifact. Copilot's file workflow, stored documents and exports are unchanged. Smaller repair responses alone do not establish lower model latency, token usage or cost.

Inspection reports runtime errors, overflow, broken images and basic accessible-name problems, with separate warnings for issues needing visual judgment. Visible enabled text inputs and textareas also receive blocking `low_input_contrast` findings for painted values or placeholders below 4.5:1 (3:1 for large text, with a 0.05 calculation tolerance), when their opaque foreground and solid background can be computed reliably. Hidden placeholders, disabled controls and uncertain compositing are excluded; their absence from findings is not a contrast certification. Field contents are not copied into these findings. The model sees original design references alongside current screenshots. An empty findings list does not prove an excellent design or certify accessibility; release acceptance additionally inspects representative complete products and their interactions. Multi-page image review is processed in bounded batches.

Form review uses a pointer click directly after filling the field, including critical invalid-input recovery within the existing action budget. Enter-only checks cannot establish that the first pointer submission works. Click preparation preserves native focus/blur ordering, so error messages that move the submit button during pointerdown remain observable. CSS selectors such as `#email[aria-invalid="true"]:focus` can assert a newly invalid field's focus without changing the expectation schema. A second successful click cannot erase the first failure. Mobile forms may scroll if their purpose and continuation are clear and all controls are reachable; requiring the entire form above the fold needs an explicit brief requirement.

Responses/Chat generation displays the current source-valid App draft as soon as its checkpoint is saved, while review and repairs continue. This preview shows the App's entry view, not a count of all completed pages. It is labeled **Not yet approved**, stays read-only during generation, and updates after each saved repair. Interrupted tasks retain their last saved preview. The final review and its warnings still determine the delivered result; a visible draft does not bypass them.

Responses/Chat review preserves every state caption and probe result while sending an exact repeated screenshot only once within the same request, page and layout viewport. Later captions explicitly reference the earlier identical image. Different image bytes or dimensions, desktop/mobile views and user-supplied references remain separate. Existing review and combined-input limits remain conservative and count the full evidence before this transport optimization. This reduces repeated image payloads; it does not skip inspection, relax approval requirements or establish lower model latency or cost. Copilot inspection attachments are unchanged.

Canvas, Preview and shared Apps show loading and runtime-error states. **Reload App** restarts the isolated page from the unchanged source. A failure is not silently replaced with a different generated page or template.

## Save and export

The canonical document records `kind: "html"`, resolved `purpose`, the Web/Mobile preset, viewport, entrypoint, files, artifact identity and timestamps. Source trees are bounded to 64 UTF-8 files and 2 MiB total. Missing or unsafe local references produce a validation error rather than an apparently successful broken App.

Preview and the standalone HTML download use the same source preparation (up to a 16 MiB prepared rendering and inspection budget). The original-source ZIP preserves the file paths and bytes; serve its entrypoint with an ordinary static server when the App uses JavaScript modules or local fetch. A saved server revision also supports PNG/PDF rendering through either browser-runner engine, subject to the existing image-size budget (up to 65,535 px tall within 100 MP total). For `design` purpose Apps with multiple HTML pages, server PNG/PDF exports capture every planned HTML page (a multi-page PDF or stacked PNG contact sheet); `prototype` Apps capture their initial entry surface. The isolated renderer captures the prepared page source directly to avoid clipping long pages in nested iframe screenshots; the downloadable HTML retains its sandbox. Native HTML PDFs contain the rendered page image(s). PNG/PDF do not enumerate every interactive state of a running App. Node-based editable Office exports remain specific to node-UI prototypes.

Additional requested textual deliverables remain separate from the canonical App files. Old versions keep their source, and Restore creates a new revision containing the exact historical document.

In signed-in Web, select a saved HTML App, UI Prototype or Diagram in **Version history** to record your
personal decision: **标记可用**, **需要修改** with a note, or **撤回我的验收**.
The decision belongs to your account and that exact saved version; its Preview
and downloads use the same source. Saving changes or restoring a version creates
a new revision that starts unreviewed. Other editors keep their own decisions.
Project editing permission is required to submit, including when retrying an
uncertain response. A submitted decision may finish for its original version
after switching versions or closing history. Reopen that version to read it.
These records do not approve model checks or grant team publication permission.
Desktop App snapshots do not yet support this immutable version review.

## Runtime boundary

Authored JavaScript runs in an opaque-origin iframe using `sandbox="allow-scripts allow-forms"`, with no same-origin, popup or top-navigation permission. Form events can run local JavaScript; CSP `form-action 'none'` prevents network submissions. The App cannot inspect the Canvas document or reuse the Canvas login state. The standalone HTML contains the same isolation wrapper. Network access is disabled. Offline `fetch` supports GET and HEAD for declared files and embedded `data:` URLs. Percent escapes represent individual bytes, including binary content and escapes inside Base64. A URL fragment is excluded from the response. This delivers an interactive front-end App, without claiming to connect a backend or perform real business writes.

Local HTML link navigation and local `method="get"` form targets are supported. Because pages run inside an isolated `srcdoc` frame where `window.location` is `about:srcdoc`, authored scripts reading the current page path, query parameters or hash should read `(window.canvasAppLocation ?? window.location)` (which exposes `{ href, pathname, search, hash }`). Direct relative assignments to `window.location`, authored base/import-map elements, nested frames and dependencies loaded from external services are not treated as resolved local source. Validation and runtime errors explain the unsupported resource where detectable.

The App source runs directly as HTML/CSS/JavaScript. React/JSX components such as shadcn/ui cannot be installed into this runtime; their design patterns must be implemented with the supported native source and interactions.

## Verification

For a local preflight without a model call, follow the [local CI setup](LOCAL_CI.md) for Chromium and PostgreSQL, then run:

```powershell
pnpm --filter @societas/browser-runner build
pnpm exec tsx scripts/verify_html_apps.ts --replay
```

Replay uses the authored Atlas Tasks fixture in `scripts/test-support/html-app-replay.json` and a scripted edit, but runs the real product, browser and isolated PostgreSQL database. It checks Keep, inline and source edits, Undo/Redo, candidate Preview/Apply, exports and restart recovery. Inspect `output/html-apps/preflight/result.json` and the screenshots. To replay a compatible Atlas source document instead, set `CANVAS_HTML_TEST_REPLAY_SOURCE` to its JSON path and omit `--replay`. Neither replay verifies model quality or OAuth.

In both replay and live `result.json`, `checks` contains completed product assertions (`PASS`). The separate `diagnostics` array records browser observation steps (`INFO`), such as reattaching an unchanged `srcdoc` for Chromium. These steps can vary between runs and do not count as additional passes. Check `status` before comparing results: a failed run can contain earlier passes.

If a reload shows a blank page, compare the timestamps in `diagnostics` with `browser-requests.json`. The product page records failed same-origin root document and main-frame script loads, distinguishing the entry script from other scripts. An HTTP error takes precedence over a subsequent browser abort for the same request. Without a response, the diagnostic reports a Chromium network code or `unknown`. Uncaught page errors record the error class, not the message. These failure diagnostics omit URLs, source text and response bodies. They do not retry the request or relax any assertion.

Additional checks, including opt-in live model runs:

```powershell
pnpm verify
pnpm test:postgres
pnpm exec tsx scripts/verify_app_user_reviews.ts
pnpm exec tsx scripts/verify_html_apps.ts
pnpm exec tsx scripts/verify_html_app_quality_live.ts
pnpm --filter @societas/desktop test:html-inspector
```

Without `--replay` or `CANVAS_HTML_TEST_REPLAY_SOURCE`, `verify_html_apps.ts` uses the current authorized GitHub credential in process memory to run real Copilot generation and editing. It writes evidence under `output/html-apps/product/`. Google identity and selected-model metadata are explicitly local fixtures. Inspect `result.json` and the screenshots; the existence of the script is not a passing acceptance result.

`verify_app_user_reviews.ts` is included in `test:e2e`. It exercises the real App,
HTTP routes and isolated PostgreSQL with controlled owner/editor identities and
authored HTML. It opens saved-version previews and downloaded HTML, saves source
changes as a new unreviewed version, switches accounts, restarts the runtime and
browser, and withdraws a decision without changing the saved source. Evidence is
written to `output/app-saved-review/real-app/` (or `CANVAS_APP_REVIEW_OUTPUT`). It
does not establish OAuth, live model quality or real-user adoption.

`verify_html_app_quality_live.ts` generates distinct bookshop, booking and habit-recording briefs, records exact inspection source and screenshots, and checks primary interactions at 1280/390/320 pixels. Set `CANVAS_QUALITY_SCENARIO` to `fieldnotes`, `morrow` or `huanhuan` to run one case. `test:html-inspector` runs the actual Electron inspection window on the supported desktop host. `verify_reference_app_design_live.ts` additionally accepts `CANVAS_DESIGN_REFERENCE` and locally prepared photo assets for reference-driven visual acceptance; these user-supplied artifacts remain under ignored `output/`.

`pnpm exec tsx scripts/verify_generation_pages.ts` checks progressive page previews through the real product server, NDJSON transport and browser UI with controlled generation events. It covers pages appearing before completion, failure retention, sandbox isolation, Web viewport fitting and final App navigation. Its report and screenshots are written to `output/playwright/generation-pages/`; this transport/UI check does not claim live model inference or production persistence.

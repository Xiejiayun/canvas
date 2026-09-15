# Native HTML Apps

New Web and Mobile App requests generate native HTML/CSS/JavaScript source. The source files are the saved artifact, not an attachment to a generated node graph. Existing UI-node prototypes and the Service booking / Work items reference examples remain editable in their original representation.

## Create and edit

Describe the App in the home composer or create a Web/Mobile artifact in a workspace. The model returns an entrypoint and a portable file tree. Canvas displays that entrypoint in a sandboxed browser viewport. Use **Interact with …** to operate the App on the Canvas, or open **Preview**.

Choose **Auto**, **Design** or **Prototype** for the requested deliverable. Auto classifies a new request from its purpose: visual page designs emphasize complete page content and composition; interactive prototypes also implement working journeys and state changes. An explicit selection overrides that classification. Existing HTML edits retain their purpose unless explicitly switched; legacy Apps are treated as prototypes. Purpose and visual style are independent: both purposes can use any suitable design direction.

Use **Attach image** or paste an image into the prompt. Choose **Design reference** to guide composition, typography and visual hierarchy, or **Use in App** to include the actual image in the page. The model receives image inputs, not just filenames or URLs. Reference screenshots are not pasted into the generated product. Page assets are optimized before upload and retained in canonical source, so preview and exported HTML do not depend on a private image URL. Up to four images can be attached; raw inputs are validated against their actual format and dimensions. Durable project generation resolves pinned image revisions under the authenticated project and actor. Local desktop sessions send validated image inputs through the separate account/local generation route.

An Image workflow result connected to App instructions now supplies the real image as a page asset. Large workflow images must fit the portable App image budget; oversize images are rejected before model generation with a resize/compression instruction.

Select the App, then choose **Edit App** in the Canvas toolbar. **Content** lets you choose a page, click its text in the edit preview or select it from **Page content**, and change the text, color, background, font size, alignment and bold formatting. Choose **Save changes** to update the Canvas. **Reset edits** discards unsaved changes. Undo/Redo, draft saves, Keep/history, reload and exports all use the edited original source.

The editor uses the Canvas area directly, alongside the assistant, without a popup or backdrop. Content preview and text properties have separate space, and Save/Reset stay visible at the bottom. **Back to canvas** exits editing; switching between the Canvas and Workflow views retains the draft. On narrow screens the preview and properties stack vertically. The edit preview pauses App scripts and navigation so clicks select content. **Preview** in the editor header runs the saved App normally. Text created at runtime by JavaScript can be changed through **Source** or **Ask Canvas**. Text with inline markup is edited in separate text runs so links, emphasis and other child elements remain intact. Content editing does not convert the App into a node graph.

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

With the configured hosted browser runner, Copilot sees actual desktop and mobile screenshots through `inspect_canvas_app`. Compatible Responses/Chat models receive screenshots during a separate visual review and refinement loop. Desktop local models use a hidden, isolated Electron inspection window. Each HTML entrypoint is checked at 1280 and 390 CSS pixels. Interactive prototype pages also require an exercised primary flow, including relevant intermediate states and return/reopen behavior; screenshots are captured after each probe. Source changes invalidate prior evidence. A screenshot-only recheck cannot erase a failed interaction on unchanged source. A browser-runner outage is reported as unavailable review, rather than repeatedly regenerating otherwise valid source.

Inspection reports runtime errors, overflow, broken images and basic accessible-name problems, with separate warnings for issues needing visual judgment. The model sees original design references alongside current screenshots. An empty findings list does not prove an excellent design or certify accessibility; release acceptance additionally inspects representative complete products and their interactions. Multi-page image review is processed in bounded batches.

Canvas, Preview and shared Apps show loading and runtime-error states. **Reload App** restarts the isolated page from the unchanged source. A failure is not silently replaced with a different generated page or template.

## Save and export

The canonical document records `kind: "html"`, resolved `purpose`, the Web/Mobile preset, viewport, entrypoint, files, artifact identity and timestamps. Source trees are bounded to 64 UTF-8 files and 2 MiB total. Missing or unsafe local references produce a validation error rather than an apparently successful broken App.

Preview and the standalone HTML download use the same source preparation. The original-source ZIP preserves the file paths and bytes; serve its entrypoint with an ordinary static server when the App uses JavaScript modules or local fetch. A saved server revision also supports PNG/PDF rendering of its initial entry surface through either browser-runner engine, subject to the existing image-size budget. The isolated renderer captures the prepared entry source directly to avoid clipping long pages in nested iframe screenshots; the downloadable HTML retains its sandbox. Native HTML PDFs contain the rendered page image. PNG/PDF do not enumerate every state of a running App. Node-based editable Office exports remain specific to node-UI prototypes.

Additional requested textual deliverables remain separate from the canonical App files. Old versions keep their source, and Restore creates a new revision containing the exact historical document.

## Runtime boundary

Authored JavaScript runs in an opaque-origin iframe using `sandbox="allow-scripts allow-forms"`, with no same-origin, popup or top-navigation permission. Form events can run local JavaScript; CSP `form-action 'none'` prevents network submissions. The App cannot inspect the Canvas document or reuse the Canvas login state. The standalone HTML contains the same isolation wrapper. Network access is disabled; local `fetch` reads declared files. This delivers an interactive front-end App, without claiming to connect a backend or perform real business writes.

Local HTML link navigation is supported. Direct relative assignments to `window.location`, authored base/import-map elements, nested frames and dependencies loaded from external services are not treated as resolved local source. Validation and runtime errors explain the unsupported resource where detectable.

The App source runs directly as HTML/CSS/JavaScript. React/JSX components such as shadcn/ui cannot be installed into this runtime; their design patterns must be implemented with the supported native source and interactions.

## Verification

```powershell
pnpm verify
pnpm test:postgres
pnpm exec tsx scripts/verify_html_apps.ts
pnpm exec tsx scripts/verify_html_app_quality_live.ts
pnpm --filter @societas/desktop test:html-inspector
```

`verify_html_apps.ts` is opt-in: it uses the current authorized GitHub credential in process memory to run real Copilot generation and editing, launches isolated PostgreSQL and real product/browser services, and writes evidence under `output/html-apps/product/`. Google identity and selected-model metadata are explicitly local fixtures. It checks source editing, queued AI Preview/Apply, save/reload, reopened HTML/ZIP interactions at desktop/mobile widths, PNG/PDF, process restart and history restoration. Inspect `result.json` and the screenshots; the existence of the script is not a passing acceptance result.

`verify_html_app_quality_live.ts` generates distinct bookshop, booking and habit-recording briefs, records exact inspection source and screenshots, and checks primary interactions at 1280/390/320 pixels. Set `CANVAS_QUALITY_SCENARIO` to `fieldnotes`, `morrow` or `huanhuan` to run one case. `test:html-inspector` runs the actual Electron inspection window on the supported desktop host. `verify_reference_app_design_live.ts` additionally accepts `CANVAS_DESIGN_REFERENCE` and locally prepared photo assets for reference-driven visual acceptance; these user-supplied artifacts remain under ignored `output/`.

`pnpm exec tsx scripts/verify_generation_pages.ts` checks progressive page previews through the real product server, NDJSON transport and browser UI with controlled generation events. It covers pages appearing before completion, failure retention, sandbox isolation, Web viewport fitting and final App navigation. Its report and screenshots are written to `output/playwright/generation-pages/`; this transport/UI check does not claim live model inference or production persistence.

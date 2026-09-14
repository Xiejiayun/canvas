# Native HTML Apps

New Web and Mobile App requests generate native HTML/CSS/JavaScript source. The source files are the saved artifact, not an attachment to a generated node graph. Existing UI-node prototypes and the Service booking / Work items reference examples remain editable in their original representation.

## Create and edit

Describe the App in the home composer or create a Web/Mobile artifact in a workspace. The model returns an entrypoint and a portable file tree. Canvas displays that entrypoint in a sandboxed browser viewport. Use **Interact with …** to operate the App on the Canvas, or open **Preview**.

Select the App, then choose **Edit App** in the Canvas toolbar. **Content** lets you choose a page, click its text in the edit preview or select it from **Page content**, and change the text, color, background, font size, alignment and bold formatting. Choose **Save changes** to update the Canvas. **Reset edits** discards unsaved changes. Undo/Redo, draft saves, Keep/history, reload and exports all use the edited original source.

The edit preview pauses App scripts and navigation so clicks select content. **Open interactive preview** runs the saved App normally. Text created at runtime by JavaScript can be changed through **Source** or **Ask Canvas**. Text with inline markup is edited in separate text runs so links, emphasis and other child elements remain intact. Content editing does not convert the App into a node graph.

**Source** retains the full file editor: choose a file, edit it, then select **Save source**. Desktop/Mobile controls change the viewport; they do not rewrite responsive CSS. For AI changes, select the entire prototype and describe the change.

The renderer supports ordinary browser layout, inline SVG, local stylesheets and CSS imports, classic JavaScript, local JavaScript modules, and local source resources. Relative HTML links navigate within the App. Bitmap images and fonts can be embedded as data URLs. Files requiring a compiler, such as JSX/TypeScript, or npm dependencies must be compiled to browser source first; Canvas does not claim to run a package build for these documents.

During new Copilot Web/Mobile generation, Canvas can show the planned pages immediately and replace each placeholder with its validated page preview as it becomes ready. Completed previews remain visible while later pages are being created, and remain available if generation stops. These are temporary previews; the complete App is saved once final generation succeeds. Each preview refers to a distinct HTML entrypoint, so a single-page App is shown as one page rather than treating its scripts or stylesheets as additional pages.

## Save and export

The canonical document records `kind: "html"`, the Web/Mobile preset, viewport, entrypoint, files, artifact identity and timestamps. Source trees are bounded to 64 UTF-8 files and 2 MiB total. Missing or unsafe local references produce a validation error rather than an apparently successful broken App.

Preview and the standalone HTML download use the same source preparation. The original-source ZIP preserves the file paths and bytes; serve its entrypoint with an ordinary static server when the App uses JavaScript modules or local fetch. A saved server revision also supports PNG/PDF rendering of its initial entry surface through either browser-runner engine, subject to the existing image-size budget. The isolated renderer captures the prepared entry source directly to avoid clipping long pages in nested iframe screenshots; the downloadable HTML retains its sandbox. Native HTML PDFs contain the rendered page image. PNG/PDF do not enumerate every state of a running App. Node-based editable Office exports remain specific to node-UI prototypes.

Additional requested textual deliverables remain separate from the canonical App files. Old versions keep their source, and Restore creates a new revision containing the exact historical document.

## Runtime boundary

Authored JavaScript runs in an opaque-origin iframe using `sandbox="allow-scripts allow-forms"`, with no same-origin, popup or top-navigation permission. Form events can run local JavaScript; CSP `form-action 'none'` prevents network submissions. The App cannot inspect the Canvas document or reuse the Canvas login state. The standalone HTML contains the same isolation wrapper. Network access is disabled; local `fetch` reads declared files. This delivers an interactive front-end App, without claiming to connect a backend or perform real business writes.

Local HTML link navigation is supported. Direct relative assignments to `window.location`, authored base/import-map elements, nested frames and dependencies loaded from external services are not treated as resolved local source. Validation and runtime errors explain the unsupported resource where detectable.

## Verification

```powershell
pnpm verify
pnpm test:postgres
pnpm exec tsx scripts/verify_html_apps.ts
```

The last command is opt-in: it uses the current authorized GitHub credential in process memory to run real Copilot generation and editing, launches isolated PostgreSQL and real product/browser services, and writes evidence under `output/html-apps/product/`. Google identity and selected-model metadata are explicitly local fixtures. It checks source editing, queued AI Preview/Apply, save/reload, reopened HTML/ZIP interactions at desktop/mobile widths, PNG/PDF, process restart and history restoration. Inspect `result.json` and the screenshots; the existence of the script is not a passing acceptance result.

`pnpm exec tsx scripts/verify_generation_pages.ts` checks progressive page previews through the real product server, NDJSON transport and browser UI with controlled generation events. It covers pages appearing before completion, failure retention, sandbox isolation, Web viewport fitting and final App navigation. Its report and screenshots are written to `output/playwright/generation-pages/`; this transport/UI check does not claim live model inference or production persistence.

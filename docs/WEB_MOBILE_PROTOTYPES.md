# Web and Mobile app prototypes

New model-generated Web/Mobile Apps now use [native HTML/CSS/JavaScript](HTML_APPS.md).
The node-based experience contract below remains supported for existing prototypes,
their edits, and the Service booking / Work items reference examples. Its historical
acceptance results do not describe the native HTML generation path.

Canvas can create responsive browser prototypes with a recorded design brief, semantic design variables, local interactions and review findings. Web and Mobile examples use the same artifact, editor, Preview and export paths as generated applications.

## Create a prototype

Run `pnpm dev`, open the reported local URL, configure a model connection, and describe the Web or Mobile application in the home-screen prompt. For example, ask for a Web service-booking app or a Mobile work-item review app. Canvas uses the selected model to generate the prototype. The home screen has no reference-example launcher; existing canvases remain available in **Recent** and the session history.

Use **Design review** in the canvas toolbar to inspect the audience, primary task, visual direction, assumptions, required flows and design variables. Select an object on the canvas to edit its text, field label, input type, required state, typography or supported navigation. A direct style edit detaches only the edited property from its token reference.

**Preview** runs the current version in a sandbox. For node-based Web and Mobile prototypes, both Preview and the interactive HTML downloaded from Design review open on the page selected in the editor. Use **Review screen** to visit other pages. The review toolbar can also reset local state or fail the next simulated submission. These controls help review loading, empty, error and success cases; they are separate from the app's task navigation.

With a Mobile device frame, **Screen** follows navigation inside the prototype. Choosing a screen uses the running simulation, so changing screens does not clear form entries. Switching to another frame or back to **Fit** opens the current screen in a fresh simulation. These preview choices do not change the page saved in the editor.

**Download interactive HTML** in Design review retains the current local version and its interactions. Signed-in server workspaces continue to use the existing durable revision/export paths, including the React ZIP. Unsaved browser samples display **Canvas unsaved**. They do not claim a server save; downloaded HTML is the way to retain a standalone browser sample. Desktop session files use their existing persistence path.

## Supported semantics

- Pages contain a validated, acyclic ownership tree with ordered roots and children.
- Containers support vertical, horizontal and free layouts. Responsive documents use real flow layout, wrapped rows and content-sized text. Fixed artboards retain authored coordinates and offer explicit fit/actual-size controls.
- Text and controls preserve color, font size, font family, weight, line height, border and radius overrides. Color/font values can reference named design variables with `token:<name>`.
- Inputs have visible labels, field names, form membership, required state, helpers and supported native input types. Select controls have explicit options. Validation errors belong to the individual field, even when another page reuses its node ID. Editing a field clears the previous error from its visible and accessible descriptions without removing its help text.
- Buttons navigate, go back, reset local state, set a named state value or submit a local form to a declared success page. Arbitrary JavaScript actions are rejected.
- Conditional visibility supports equality, inequality and case-insensitive query matching. Filter and form values survive page navigation. Following a link starts at the top of the new screen's content, while **Back** restores focus to the originating control if it is still visible.
- Local submission validates the form across its pages, focuses the invalid field, shows pending/error feedback and retains input for retry. While the simulation is pending, fields and state-changing buttons are disabled so the validated values cannot change. Navigation and reset remain available. Leaving the screen cancels the simulation but keeps the entered values. No appointment, email, payment or business-system write is performed.
- Keyboard navigation, visible focus, Back focus restoration, reduced motion, safe-area padding, long content and reduced viewport height are covered by browser checks. Escape can close an embedded Preview without expanding its sandbox permissions.
- Image nodes without a resolved bitmap are explicitly labelled **Image placeholder**. An asset identifier alone is not proof a real image was rendered.

Mobile examples target **mobile-web**. The experience can record `ios` or `android` as a design target, but rendering in a browser does not constitute an installed native app or native-device validation.

## Design and review workflow

The process follows the [approved design](superpowers/specs/2026-09-13-web-mobile-prototypes-design.md): interpret the request, define tasks and flows, select an art direction and design variables, generate the artifact, render it, inspect evidence, and apply a scoped correction.

Existing node-UI documents retain their experience, flows and deterministic quality checks when edited. New OpenAI-compatible and Copilot Web/Mobile creation uses the native source-file schema instead; browser layout and interaction come directly from those HTML/CSS/JavaScript files.

The former node-generation schema allowed 4–64 nodes per page. The reference Web work queue needs 46 nodes. Existing responsive node documents can extend to 8,000 authored pixels while their default device viewport remains separate; fixed artboards retain the original viewport limits. Historical strict response examples measured approximately 13,200–20,307 tokens by characters divided by four; this estimate does not apply to native HTML generation.

PNG/PDF export retains its existing rendering budget: at most 12 pages, authored page width 240–4,032 and height 240–4,096 pixels, with each actual rendered page no larger than 4,096 pixels per dimension. Total image and HTML limits also apply. Longer responsive documents can use HTML/React; support for 8,000 authored pixels does not expand the PNG/PDF budget.

The generated schema was checked against the current [OpenAI Structured Outputs requirements](https://developers.openai.com/api/docs/guides/structured-outputs): 166 properties across 27 closed objects, all fields required, and at most seven nested object/array levels. Optional fields use nullable schemas. This static compatibility check is not a live inference result or a guarantee for fine-tuned models and third-party compatible endpoints. The original request is preserved up to the existing account API's 20,000-character limit; derived references support its 320-character prototype identifiers.

The artifact's `experience.version = 1` is an optional extension of `schemaVersion = 1`; absence keeps fixed-coordinate layout. The optional extension is validated as part of the existing prototype authority, not stored in a new database. Experience, node presentation, actions and form semantics survive the client round trip and normal draft saving. UI document writes declare `uiExperienceVersion: 1` in the Draft save/Keep request body. The server rejects a client without this capability when the existing revision contains extension semantics, including labelled/required fields or presentation added to a legacy artboard without an experience. Placement-only requests remain compatible.

If the project context pins an available design system, the existing project-scoped revision store supplies a bounded token projection. Generated artifacts record that source revision and resolved values. If it is unavailable, generation records locally created variables rather than claiming to use a resource it did not receive.

Deterministic checks cover declared flow reachability, labels, supported actions, target sizes, resolvable tokens and computable contrast. Their report always distinguishes these checks from actual rendering. Existing bounded generation repair receives actionable findings; semantic editing corrects newly introduced problems within the selected scope.

A report with no rule errors is **not** a WCAG conformance certificate or visual approval. Actual reflow, zoom, focus, interaction and composited contrast need browser evidence. Usability with real users and native-device behavior require their own evaluations. The user still decides whether to Keep a candidate.

## Standards

The standards and exact rule boundaries are documented in the approved design:

- [WCAG 2.2](https://www.w3.org/TR/WCAG22/) AA for the Web accessibility baseline.
- [ARIA APG](https://www.w3.org/WAI/ARIA/apg/) for keyboard and focus behavior.
- [Apple HIG](https://developer.apple.com/design/human-interface-guidelines/accessibility) and [Android adaptive UI](https://developer.android.com/develop/ui/compose/layouts/adaptive) for platform conventions.
- [GOV.UK prototyping guidance](https://www.gov.uk/service-manual/design/making-prototypes) for testing task/risk assumptions with an appropriate prototype.

Keep units distinct: WCAG's AA target rule is 24 CSS px with defined exceptions; the project mobile-browser target is 44 CSS px. Apple points and Android dp are separate native-platform measurements. No aesthetic score compensates for a functional, accessibility, responsive or isolation failure.

## Reproduce verification

Node-based UI prototypes export a standalone React ZIP. Keep the included
`.npmrc` when extracting it and use the `pnpm@10.33.0` version pinned in its
`package.json` for `pnpm install --frozen-lockfile` and `pnpm build`. The
offline verification below needs that toolchain and the exported project's
dependencies in the local pnpm store. For a cold store, run the frozen install
once in an extracted project with registry access before repeating the check.

From the repository root:

```powershell
pnpm verify
pnpm test:postgres
pnpm exec tsx scripts/verify_web_mobile_prototypes.ts
```

For the actual editor flow, start a local product server and run the editor verification script with its optional local URL argument:

```powershell
pnpm --filter @societas/product exec vite --host 127.0.0.1 --port 5187 --strictPort
pnpm exec tsx scripts/verify_web_mobile_editor.ts http://127.0.0.1:5187
```

The standalone harness renders all reference pages at 320, 390, 1440 and 1920 CSS px widths, checks 200% text, runs both complete tasks and their recovery paths, builds and exercises the exported React archives, and verifies image/PDF export and print/live parity. The editor harness supplies Service booking and Work items reference snapshots through the existing `App.initialSnapshot` prop in a browser-only test entry. It checks that Preview and downloaded HTML open on the edited contact page, retain edits across page switches, and that dismissing Preview restores keyboard focus. These fixtures require no model connection and do not add a product entry point. Both harnesses write screenshots, logs and machine-readable results under `output/web-mobile-prototypes/`.

`pnpm exec tsx scripts/verify_canvas_sessions.ts` separately verifies durable session creation, history and saving through the normal home-screen prompt. It uses isolated Google identity and model-selection fixtures, maps exact sample prompts to reference documents at its test server boundary, and retains the real HTTP, PostgreSQL and Chromium rendering path. It requires cached Chromium and either Docker or an [isolated PostgreSQL 16.14 instance](LOCAL_CI.md); it does not exercise OAuth or model inference.

If the workspace does not open, compare `sessionLoads` in `output/playwright/canvas-sessions/result.json` with the failed screenshot and last checkpoint. This timeline records the Vite workspace module's HTTP status, same-origin script failures in the main frame and the error class caught by the workspace loader. It omits URLs, messages and response bodies. A 200 response does not prove that the module executed, and a caught `TypeError` alone does not identify a network failure. Observation does not retry a request or change the acceptance criteria.

Evidence records source hashes and detects source changes during a run. A failed or stale run is diagnostic evidence, never a passing result. Refer to [the historical acceptance record](WEB_MOBILE_PROTOTYPES_ACCEPTANCE.md) for its original source and results; its local attachments are not included in a clean checkout. Run the commands above to verify the current source.

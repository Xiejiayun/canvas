# Web / Mobile Prototypes Implementation Plan

> For agentic workers: execute the tasks with separate implementation ownership and independent review. Use checkbox steps to record actual evidence. The user approved autonomous implementation on 2026-09-13; no further execution-choice approval is needed.

**Goal:** Generate, edit, preview and export accessible, responsive Web/Mobile browser prototypes with working task flows and traceable design checks.

**Architecture:** Extend the existing UI artifact with optional, validated experience semantics. Existing documents remain fixed artboards; new responsive documents opt into tree-based layout. One browser-safe renderer owns Preview and exported HTML/React behavior; existing persistence, candidate, generation providers and project context remain authoritative.

**Tech Stack:** TypeScript, React, native HTML controls, CSS flex/grid, existing tsx/node tests, Vitest and Playwright browser infrastructure; Node >=24, pnpm 10.33.0.

**Spec:** `docs/superpowers/specs/2026-09-13-web-mobile-prototypes-design.md`

## Global constraints

- Work only in `C:\workspace\canvas-web-mobile-prototypes`, branch `user/jiaxie/web-mobile-prototypes`, baseline `7e69b924`.
- No new canonical stores or task engine. No generated arbitrary JavaScript; interactions are declarative local simulations.
- Existing schemaVersion 1 documents preserve fixed-coordinate semantics. Optional experience.version 1 enables explicit new semantics; old readers must not silently discard new data.
- Web reflow at 320 CSS px, review viewports 390×844, 1440×900 and 1920×1080; no scale-to-fit claim counts as reflow.
- Ordinary text 4.5:1, applicable large text 3:1, necessary non-text information 3:1. Project mobile Web touch target 44 CSS px; distinguish iOS pt and Android dp.
- Hard checks, rendered evidence and human visual judgment are separate. Report partial accessibility checks truthfully; do not claim blanket AA compliance.
- No external publication or push is required. Local design/implementation commits are permitted by the approved workflow after validation.

## Shared interfaces

Add optional `experience?: UiExperience` to UiPrototypeDocument. Preserve it through all readers/writers. The embedded tokens are the immutable resolved projection for this artifact, optionally pinned to a project DesignSystemRevision; they do not introduce a second resource store.

```ts
interface UiExperience {
  version: 1;
  platform: "web" | "mobile-web" | "ios" | "android";
  layout: "fixed" | "responsive";
  language?: string;
  designSystemRevisionId?: string;
  tokens: Record<string, string | number>;
  brief: { originalPrompt: string; audience: string; primaryTask: string; artDirection: string; assumptions: string[] };
  flows: { name: string; entryPageId: string; completionPageId: string }[];
  initialState?: Record<string, string>;
}
interface UiPresentation {
  background?: string; color?: string; borderColor?: string; radius?: number;
  fontSize?: number; fontFamily?: string; fontWeight?: number; lineHeight?: number;
  align?: "left" | "center" | "right";
}
type UiAction = { type: "back" }
  | { type: "reset"; formId?: string }
  | { type: "set-state"; key: string; value: string }
  | { type: "submit"; formId: string; successPageId: string };
interface UiVisibility { key: string; operator: "equals" | "not-equals" | "includes"; value: string }
```

UiNodeBase gains optional `presentation` and `visibleWhen`. Presentation color/font strings may use `token:<name>` references; values resolve against experience.tokens and are validated before rendering. UiButtonNode gains optional action (mutually exclusive with legacy navigateToPageId). UiInputNode gains optional label, inputType (`text|email|tel|date|number|search|select`), fieldName, formId, required, helpText and options (`{value,label}[]`). UiPage gains optional state (`normal|loading|empty|error|success`). Missing new fields preserve the legacy document. Parent/child membership is exact and acyclic; page navigation cycles remain valid.

## Task 1: Artifact contracts, validation and representative fixtures

**Owner/files:** artifact agent; `packages/prototype-artifacts/src/contracts.ts`, `validation.ts`, new `ui-reference-prototypes.ts`, corresponding tests. Parent owns index exports.

**Consumes:** shared interfaces above. **Produces:** validated UiExperience/UiAction/UiPresentation/UiVisibility types, `createUiReferencePrototype({scenario,preset,prototypeId,now})` for `booking|work-items` and `web|mobile`.

- [x] Add regressions for detached parent cycles, duplicate child ownership, invalid actions/references, unsafe presentation values, missing token references, old-document round trips and new-field preservation.

```ts
assert.throws(() => validatePrototypeArtifactDocument(cyclicDocument), /cycle|root|parent/i);
assert.deepEqual(validatePrototypeArtifactDocument(reference), reference);
```

- [x] Implement optional semantic extension with bounded strings/maps, finite values, safe colors/font families, action/flow destination checks and no arbitrary script/HTML fields.
- [x] Build two complete responsive reference experiences. Booking covers discover/detail/date+slot/contact/success and recovery. Work items covers search/filter/detail/action/result and empty/error/loading states. Use original content, semantic tokens, reachable routes and no external image dependency.
- [x] Run `pnpm --filter @societas/prototype-artifacts test` and typecheck.

## Task 2: Shared browser runtime and exports

**Owner/files:** renderer agent; new `packages/prototype-artifacts/src/ui-renderer.ts` and browser runtime/CSS helpers as needed, `packages/product-runtime/src/ui-deliverable.ts`, renderer/export tests. Parent owns Preview adapter and index exports.

**Consumes:** validated UiPrototypeDocument. **Produces:** `renderUiPrototypeHtml(document, options?)`, `UI_PROTOTYPE_CSS`, `UI_PROTOTYPE_SCRIPT` (self-contained browser runtime source) for export reuse. Options support title/revision metadata and print page selection, without accepting untrusted executable strings.

```ts
const html = renderUiPrototypeHtml(document);
assert.ok(html.includes('name="viewport"'));
assert.ok(!html.includes('<script>alert("untrusted")</script>'));
```

- [x] Use native button/input/select, visible field labels, helper/error associations, retained values, keyboard focus and reduced-motion styles.
- [x] Implement navigate/back/reset/set-state/submit as local state. Submit validates named form controls, presents pending/result, preserves values on simulated failure and allows retry. Clearly mark local simulation; expose failure scenarios in the prototype review toolbar only where applicable.
- [x] Responsive experience renders the actual node tree using container layout and wraps rows at a content-appropriate breakpoint; text and controls grow with content. Legacy fixed layout retains authored geometry with explicit fit/actual-size controls.
- [x] Use one runtime in standalone export, in-app Preview and exported React host; React export includes source runtime and typed prototype data and builds without Canvas workspace dependencies.
- [x] Preserve metadata, CSP/sandbox compatibility, deterministic ZIP and print/image export. Run focused export/runtime tests and typecheck.

## Task 3: Generation design recipe and quality checks

**Owner/files:** generation agent; `packages/product-runtime/src/prototype-generation-provider.ts`, Copilot provider only if needed, new design-recipe helper, new `packages/prototype-artifacts/src/ui-quality.ts` and related tests. Parent owns index exports and UI.

**Consumes:** new contract, existing input intent/context. **Produces:** coherent generated experience semantics for both providers; `evaluateUiPrototype(document)` with findings `{code,severity,pageId?,nodeId?,message}` and clearly scoped automated result.

```ts
assert.ok(evaluateUiPrototype(unreachableFlow).findings.some(f => f.code === "flow-unreachable"));
assert.ok(evaluateUiPrototype(tinyTarget).findings.some(f => f.code === "target-size"));
```

- [x] Extend strict provider JSON schema and key-to-ID conversion for experience, form actions, styling, tokens and flow references; centralize so OpenAI/Copilot use the same recipe and validators.
- [x] Preserve original prompt, explicit/inferred assumptions, primary task, platform and art direction in the artifact. Resolve an available project design resource through existing context; otherwise record generated local tokens without inventing a resource revision.
- [x] Check required flow reachability, field labels, dead actions, mobile target dimensions, known contrast, safe token resolution and supported layout; do not treat incomplete render-only checks as pass.
- [x] Include actionable failures in existing bounded repair; at most two repair rounds. Keep scope-aware semantic edits valid and new fields preserved.
- [x] Run focused generation, Copilot, semantic-edit and quality tests plus typecheck.

## Task 4: Product editor, design review and sample entry

**Owner/files:** parent; `apps/product/src/client/model.ts`, `product-adapter.ts`, `preview-html.ts`, `InfiniteCanvas.tsx`, `WorkspaceShell.tsx`, `workspace-state.ts`, `App.tsx`, scoped CSS/tests and artifact index exports.

**Consumes:** all shared interfaces and quality report. **Produces:** lossless editing/persistence, correct editor control/typography presentation, visible design brief/platform/reflow status/check findings and user-accessible reference examples.

- [x] Verify new fields survive artifact → client → edited artifact serialization and server save/reload; preserve fields during selection edits, grouping/duplication and undo where supported.
- [x] Preserve presentation in the design canvas; render input controls distinctly from buttons; authored coordinates stay editable while Preview reflects responsive runtime.
- [x] Wire Preview to shared runtime and retain diagram/blank paths. Show fixed vs responsive mode and browser simulation identity truthfully.
- [x] Provide lightweight review UI for primary task, assumptions, flows, art direction, platform, version and automated findings; allow supported fields to be edited through existing inspector/prompt rather than a new design-system editor.
- [x] Make the two reference scenarios available through existing demo/example entry and persistence paths; do not replace free-form generation with fixed templates.
- [x] Run product tests, types and build; inspect actual browser behavior.

## Task 5: End-to-end evidence and completion audit

**Owner/files:** parent with independent reviewer; `scripts/verify_web_mobile_prototypes.ts`, existing test command integration if appropriate, `docs/WEB_MOBILE_PROTOTYPES.md`, evidence under ignored `output/web-mobile-prototypes/`.

- [x] Build/run actual Web and Mobile reference flows through shared Preview and exported HTML; extract and build React ZIP and exercise its main flow too.
- [x] Capture 320-wide reflow, 390×844, 1440×900, 1920×1080, 200% text and applicable loading/empty/error/success screens. Check real DOM bounds, focus, names, labels, contrast, touch targets and retained form/list state.
- [x] Visually inspect screenshots and have an independent agent review the renderings/diff. Fix concrete defects, retain evidence and limitations; native-device/user-research work is not represented as performed.
- [x] Run affected tests, `pnpm verify`, and relevant persistence integration checks when available. All required failures must be resolved or completion remains unproven.
- [x] Update acceptance document with source revision, commands, artifact paths, checks, manual visual findings and excluded native claims. Audit the entire spec before marking the goal complete.

Completed on 2026-09-13. [Acceptance record](../../WEB_MOBILE_PROTOTYPES_ACCEPTANCE.md): full `pnpm verify` exit 0 (1,549 tests), standalone browser 182/182, editor 12/12, 273 unique screenshots with matching hashes. PostgreSQL store coverage combines the full initial run with corrected-case reruns; the original combined command exited 1 and was not rerun in full. Runtime PostgreSQL passed 8/8, with a final reference persistence rerun. Source hashes, logs, deliverables and document links were checked in `output/web-mobile-prototypes/completion-audit.json`.

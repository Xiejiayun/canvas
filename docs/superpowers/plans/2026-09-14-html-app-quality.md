# HTML App quality implementation plan

> For agentic workers: execute independent tasks in the shared isolated worktree with explicit file ownership; integrate and review each result before release.

**Goal:** Improve the complete generated HTML App experience, prove the result in the real product, create a main-targeted PR and deploy its verified commit.

**Architecture:** Keep canonical HTML/CSS/JavaScript and the existing isolated browser runner. Resolve design/prototype purpose with Auto plus explicit override. Plan actual page content for design; add working flows for prototypes. Use source-linked screenshots and purpose-specific review, optional portable assets, and focused fixes for reproduced rendering/editor defects.

**Tech Stack:** TypeScript, Copilot SDK 1.0.13, compatible Responses/Chat APIs, Fastify, Playwright Chromium, Firefox BiDi, React, PostgreSQL, Azure Container Apps.

**Spec:** `docs/superpowers/specs/2026-09-14-html-app-quality-design.md`

## Global constraints

- Worktree: `C:/workspace/canvas-html-app-quality-20260914`; branch: `user/jiaxie/html-app-quality`; PR base: `main`.
- Preserve canonical source identity and opaque-origin offline execution. Never expose host credentials to generated code.
- Use source-linked evidence, never a source-validation success as proof of visual quality.
- Both production Firefox and Chromium must support the inspection contract.
- Production deployment must preserve live settings and record a rollback template.
- Improve general prompts/pipeline across varied styles. The iOS screenshot is a reference-input example; do not turn acceptance into bespoke styling for one sample.

## Task 1: Browser inspection

**Files:** `packages/browser-protocol/src/index.ts`, `apps/browser-runner/src/html-app-inspection.ts`, both UI renderers and server, `packages/product-runtime/src/html-app-inspector.ts`, corresponding tests.

**Interface:** Export `HtmlAppInspector` and `HttpHtmlAppInspector`; consume the canonical rendered HTML and return `{ inspectionId, htmlContentHash, viewport, screenshots, findings, probes, rendererVersion }`.

- [ ] Add bounded request/response parsing and provenance validation.
- [ ] Render in the existing isolated engines, wait for real readiness/fonts/images, collect initial screenshot and DOM findings.
- [ ] Execute allowed selector probes with observable outcomes and post-interaction screenshots.
- [ ] Add authenticated server route and host HTTP adapter with cancellation and byte limits.
- [ ] Prove malformed input, network blocking, runtime faults, overflow, missing images, probe failures and source identity in tests and real engines.

## Task 2: Generation and review

**Files:** `prototype-generation-provider.ts`, `copilot-prototype-generation-provider.ts`, `copilot-tool-workspace.ts`, model connection/runtime wiring and corresponding tests.

**Interfaces:** Consume Task 1 inspector as trusted host capability. Record review evidence against a digest of canonical files and entrypoint; require desktop/mobile screenshots for all HTML pages before final acceptance.

- [ ] Add concrete composition, typography, responsive and interaction instructions.
- [ ] Expose `inspect_canvas_app` to Copilot with image tool results and DOM feedback.
- [ ] Prevent validation-only, missing-page and stale-source review bypasses.
- [ ] Add screenshot-based refinement to compatible Responses and Chat generation.
- [ ] Wire production account providers and desktop-supported generation paths.
- [ ] Test source-change invalidation, all-page coverage, actual image payloads, inspector errors and cancellation.
- [ ] Persist design/prototype purpose; propagate Auto and explicit switches through Web, Desktop, durable account and workflow routes.
- [ ] Require goal, actual required content and composition for every design page; reject missing/unplanned HTML entrypoints. Exempt design from prototype interaction minima while retaining rendered review.

## Task 3: Portable visual assets and rendering parity

**Files:** a focused design-asset module and licenses, `html-sources.ts`, `html-runtime-assets.ts`, browser resource tests.

- [ ] Supply a small licensed font/icon asset selection that is bundled into canonical files without CDN dependencies.
- [ ] Preserve requested references and unaffected assets during editing.
- [ ] Reproduce and fix static `image-set()` and dynamic module-script dependency failures.
- [ ] Verify assets survive save/reload, standalone HTML and source ZIP.

## Task 4: Product finish and acceptance

**Files:** affected HTML preview/editor components and CSS, `scripts/verify_html_apps.ts`, new quality acceptance harness, evidence documentation.

- [ ] Fix identified user-visible loading, runtime error, edit and responsive defects.
- [ ] Generate multiple visual directions with identical task/content contracts and an unconstrained different-domain brief. Inspect desktop/mobile images and report genuine style differences, density tradeoffs and failures without manually patching generated sample CSS.
- [ ] Exercise real Auto design generation with concrete multi-page content, direct page previews, and an explicit switch to prototype with working state transitions.
- [ ] Exercise the real PostgreSQL-backed product create/edit/Keep/reload/history/export flow.
- [ ] Run `pnpm verify`, relevant PostgreSQL contracts, container checks, and independent code/visual review.

## Task 5: PR and deployment

- [ ] Integrate current `origin/main`, stage only intended files, review the final diff and commit.
- [ ] Push branch, create main-targeted PR and verify final SHA GitHub CI.
- [ ] Build/push product and runner images from the reviewed SHA; use the existing deployment script and preserved live template with a rollback snapshot.
- [ ] Verify latest ready revision and traffic, public health/readiness/authentication, and changed runtime behavior.
- [ ] Write the evidence report and completion audit against every acceptance requirement before marking the goal complete.

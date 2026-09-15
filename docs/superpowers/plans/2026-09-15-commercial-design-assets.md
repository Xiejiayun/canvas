# Commercial Design Assets Implementation Plan

> For agentic workers: execute the independent catalog and provider tasks with native subagents, then review and verify the integrated change.

**Goal:** Make commercially usable avatars and illustrations available to generated Canvas Apps, with portable source and correct redistribution notices.

**Architecture:** Extend the existing host materializer with a small checked-in SVG catalog. Models reference literal paths; Canvas adds only selected SVGs and family-specific license files. Original assets remain editable, and the current native HTML runtime, source limits, save/edit/export flow and visual review stay authoritative.

**Tech Stack:** TypeScript, Node.js, pinned DiceBear 9.4.3 build-time packages, original Open Peeps SVG, existing Playwright browser harness.

**Spec:** The user's approved showcase and integration request; docs/HTML_APPS.md runtime, generation and export contracts.

## Global constraints

- The already validated interactive HTML is independently committed to remote main as d9120ae. Product changes go through a main-targeted PR.
- Preserve unrelated primary-checkout changes. Work only in C:/workspace/canvas-commercial-assets-20260915.
- Keep 64 UTF-8 source files / 2 MiB per generated App; no new runtime CDN, npm build or image-generation service.
- Reuse the existing Lucide catalog. Do not import React/shadcn runtime into generated Apps.
- Include four verified CC0 DiceBear styles with eight deterministic specimens each, and six original CC0 Open Peeps SVGs.
- Catalogs are reference data outside app/; SVG bodies do not enter model text context.
- Preserve existing authored asset and legacy LICENSES.txt bytes; add per-family notices when needed.

## Task 1: Reproducible licensed asset catalog

**Files:** package.json, pnpm-lock.yaml, scripts/generate_html_design_media.mjs, packages/product-runtime/assets/html-design/media/, packages/product-runtime/src/html-design-media-data.ts, packages/product-runtime/test/html-design-media-data.test.ts.

**Consumes:** Original Open Peeps files and source manifest from the approved showcase; pinned DiceBear core, notionists, open-peeps, initials, identicon packages.

**Produces:** HTML_DESIGN_MEDIA_ASSETS keyed by canonical path, with family, title, description, keywords, svg, sha256. HTML_DESIGN_MEDIA_LICENSES keyed by dicebear/open-peeps, with path and content.

- [ ] Add exact build-time dependency versions and upstream license/provenance snapshots.
- [ ] Generate 32 deterministic avatar SVGs and include 6 unchanged original illustrations in static TS data.
- [ ] Validate safe SVG content, CC0 style allowlist, source hashes and deterministic regeneration; generator supports --check.
- [ ] Run node scripts/generate_html_design_media.mjs --check and the catalog data test.

## Task 2: On-demand portable materialization

**Files:** packages/product-runtime/src/html-design-media.ts, packages/product-runtime/src/html-design-assets.ts, packages/product-runtime/test/html-design-media.test.ts.

**Consumes:** HTML_DESIGN_MEDIA_ASSETS and HTML_DESIGN_MEDIA_LICENSES.

**Produces:** materializeHtmlDesignMedia(files: GeneratedSourceFile[]): GeneratedSourceFile[], HTML_DESIGN_MEDIA_GUIDANCE and HTML_DESIGN_MEDIA_CATALOG.

Examples:

    <img src="canvas-assets/avatars/notionists-01.svg" alt="Team member">
    <img src="../canvas-assets/illustrations/open-peeps/sitting-relaxed.svg" alt="">

- [ ] Cover missing/unknown names, nested paths, CSS and literal JavaScript references, deduplication and custom existing bytes.
- [ ] Add only referenced assets plus dicebear/open-peeps notices; preserve legacy notices during edits.
- [ ] Route through existing materializeHtmlDesignAssets and retain both source budgets.
- [ ] Verify ZIP bytes, re-materialization stability, unknown-path failures and source limits.

## Task 3: Generation context and provider integration

**Files:** packages/product-runtime/src/copilot-tool-workspace.ts, relevant provider context/test files, packages/product-runtime/test/html-design-media-integration.test.ts, docs/HTML_APPS.md.

**Consumes:** HTML_DESIGN_MEDIA_GUIDANCE and HTML_DESIGN_MEDIA_CATALOG.

**Produces:** Every HTML-generation provider knows the real paths and suitable uses; Copilot can read /workspace/asset-catalog.txt.

- [ ] Add concise optional media guidance to common generation/planning context without imposing an art style or quota.
- [ ] Add the searchable metadata catalog to HTML tool workspaces, outside app/.
- [ ] Verify Responses/Chat and Copilot build, preview, edit and submit paths use the common materializer.
- [ ] Document the curated scope, licenses, regeneration and current shadcn runtime boundary.

## Task 4: Render, real generation and review

**Files:** packages/product-runtime/test/html-design-media.browser.test.ts, scripts/verify_html_design_media_live.ts, docs/evidence/commercial-design-assets/.

- [ ] Render selected assets through original-source and sandboxed HTML exports at desktop/mobile widths; exercise an interaction and check actual nonblank pixels.
- [ ] Generate and edit a real team/community App through the authenticated Copilot provider; verify actual asset selection, offline export and retained SVG bytes.
- [ ] Inspect saved screenshots, fix visual or source defects, and record tested boundaries.
- [ ] Run targeted tests, pnpm verify and relevant build/package checks.
- [ ] Obtain independent code review; resolve findings before committing and creating the PR.
- [ ] Fetch/integrate current origin/main, push the feature branch, create the PR and inspect final CI state. Leave the feature PR unmerged.

# Canvas workspace UI redesign

**Goal:** Implement the approved Canvas home design with real saved canvases, working navigation and a coherent editor appearance.

**Design:** User-approved `canvas-home-concept.html` from this task, dated 2026-09-15. Light neutral sidebar, dark green-black actions, readable hierarchy, compact prompt composer, larger real previews, responsive project library.

**Architecture:** Extract the entry screen into `HomePage.tsx` while preserving its public `IntentEntry` export. Keep creation, image upload, model configuration and canvas loading on the existing product adapters. Catalog filters use actual prototype kinds. Device-local favorites are scoped to the signed-in account and workspace. Editor changes are visual only.

**Tech stack:** Existing React, TypeScript, Vite, Lucide, Vitest and repository Playwright.

## Constraints

- Preserve every pre-existing uncommitted image/chat/provider change.
- Use real canvas thumbnails; no demonstration project data in production.
- Retain upload/paste lifecycle protection, cancellation and save/navigation guards.
- Do not add schema migrations or pretend favorites synchronize across devices.
- Keep model and account actions available on Home; remove the Home Automations shortcut and use the existing workspace Workflow builder.
- Avoid fetching every canvas until a category filter actually needs metadata; deduplicate concurrent preview reads and bound filtering reads to three.
- Check composition at desktop and 390/320px widths, keyboard/IME submission, failures, and real product navigation.

## Implementation

- [x] Replace the entry layout and old duplicated entry CSS with `HomePage.tsx` and `home.css`; maintain `IntentEntry` compatibility.
- [x] Add tested library helpers for actual categories, conservative display titles, relative dates and account-scoped favorites.
- [x] Integrate all/recent/favorite/search views, accessible mobile navigation, real loading/error states and Cmd/Ctrl+Enter creation.
- [x] Preserve image behavior while presenting compact localized controls inside the new composer.
- [x] Improve actual mobile/web/diagram covers and retain lazy loading, inert frames and error handling.
- [x] Apply shared visual tokens and editor/dialog styling without changing canvas geometry or workflows.
- [x] Run focused browser tests, product lint/typecheck/test/build and inspect rendered desktop/mobile evidence.

## Acceptance

1. More than six saved canvases remain reachable on desktop and mobile.
2. Search updates the main catalog, filters inspect actual content, and unavailable metadata remains explicit.
3. Favorites survive reload within the same device/account and do not cross accounts.
4. Creating a canvas, opening saved content and opening model settings use existing real actions.
5. IME confirmation does not submit; supported submission checks upload/opening state.
6. Real previews are recognizable, inactive, lazy-loaded and recover honestly from unavailable content.
7. The PR preserves the main-branch generation and image-upload behavior; unrelated local chat-image work is excluded.

## PR validation

- Based on `origin/main` at `aa8812e5757138ef82fab918fb3bb45c881cc8b3`.
- Product TypeScript checking, lint, production client/server build and root version validation passed in the isolated PR worktree.
- Focused App, Home and thumbnail suites: 3 files, 38 tests passed. Coverage includes mobile catalog access, scoped favorites, creation and IME guards, image preparation, preview recovery and actual thumbnail geometry.
- Full product suite: `pnpm --filter @societas/product exec vitest run --maxWorkers=1` — 51 test files, 664 tests passed on the isolated PR contents.
- The original sibling-page rendering assertions remain in the thumbnail test.
- Review captures use representative test fixtures, not production account data: [desktop](../../images/ui-redesign/desktop.png) and [mobile covers](../../images/ui-redesign/mobile-covers.png).
- Home no longer exposes the Automations shortcut. The existing workspace Workflow builder remains available through its established navigation.

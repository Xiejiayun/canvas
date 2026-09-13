# Copilot Planning and Search Implementation Plan

**Goal:** Generate prompt-specific TODOs, execute them sequentially, and use Copilot native web search with live Web/desktop progress.

**Architecture:** Extend the existing provider with planning and completion tools. Stream typed progress over existing authenticated generation routes; retain legacy JSON and existing artifact validation.

**Tech Stack:** TypeScript, GitHub Copilot SDK 1.0.13, Fastify, React, Electron, pnpm.

**Spec:** `docs/superpowers/specs/2026-09-13-copilot-planning-search-design.md`

## Constraints

- Search only through native GitHub Copilot; no additional search provider or credential.
- Keep account ownership, isolation, deadlines, and closed request validators.
- Run actual inference and browser verification before creating a new PR targeting `main`.

## Task 1: Copilot planning and ordered execution

Files: `packages/product-runtime/src/prototype-generation-provider.ts`, `copilot-prototype-generation-provider.ts`, and the provider's existing tests.

- [x] Add optional `onProgress(progress: PrototypeGenerationProgress)` and `signal` to generation input, and optional `progress` to output. Snapshots contain `steps: {id,label,status}[]` and `sources: {title,url}[]`.
- [x] Add terminal plan/task tools and enforce ordered task completion before accepting `submit_canvas_artifact`; validate plan size, text, and final artifact task.
- [x] Enable `mcp:web_search` with `githubMcpToolConfig.additionalTools: ["web_search"]`; correlate start/completion events and require search evidence before completing search tasks.
- [x] Cover premature submissions, malformed plans, failed research, source validation, artifact repair, cancellation, and cleanup with `pnpm --filter @societas/product-runtime exec tsx --test test/copilot-prototype-generation-provider.test.ts`.

## Task 2: Authenticated live progress transport

Files: product server `app.ts`; runtime workspace/model-connection handlers and composition; related tests.

- [x] Forward trusted optional progress callback alongside the existing AbortSignal.
- [x] Negotiate `application/x-ndjson`, emit `{type:"progress",progress}` and `{type:"result",statusCode,body}`, and keep ordinary JSON callers compatible.
- [x] Abort on disconnect/deadline and verify authorization still precedes generation.

## Task 3: Web and desktop task display

Files: product model/reducer/adapter/sidebar; desktop account client, service, IPC/preload bridge; related tests.

- [x] Parse bounded NDJSON progress and terminal results with legacy JSON support.
- [x] Render dynamic tasks and source links, preserving terminal state and failures.
- [x] Scope desktop progress to its invoking request and remove subscriptions after completion.
- [x] Verify parser, state transitions, rendered UI, and desktop request isolation.

## Task 4: Acceptance and PR

Files: live verification script and evidence report.

- [x] Exercise the official SDK with the existing authorized GitHub account without persisting credentials.
- [x] Run at least two distinct prompts, including live web search, and inspect valid editable output and source evidence in a real browser.
- [x] Run `pnpm verify` and inspect the final diff. Final focused checks also cover fixes found during live acceptance.

Publish the validated changes on `user/jiaxie/copilot-planning-web-search` as a new PR with base `main`; the PR contains the acceptance evidence and reproduction commands.

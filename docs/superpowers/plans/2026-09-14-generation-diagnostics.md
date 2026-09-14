# Generation Diagnostics Implementation Plan

**Goal:** Identify generation failures by request, provider, step, elapsed time and stable failure category, with retained Azure logs.

**Architecture:** Providers attach allowlisted diagnostics to typed failures. Existing handlers preserve safe failure details. The HTTP boundary records request start, step transitions and terminal business status using its request logger, including failures inside HTTP 200 streams. A dedicated Azure deployment enables historical collection for the existing environment.

**Tech Stack:** TypeScript, Node.js, Fastify/Pino, existing Node/Vitest tests, Azure Container Apps, Log Analytics, Bicep.

**Spec:** User-approved recommendations in `C:/workspace/canvas/output/generation-incident-20260914/analysis.md`.

## Constraints

- Work in the isolated `user/jiaxie/generation-diagnostics` worktree; preserve concurrent changes in the original checkout.
- Never log credentials, prompts, tool arguments/results, source documents, raw exceptions or upstream response bodies.
- Preserve generation budgets, task execution rules, model selection and cleanup behavior.
- Configure historical logging without replacing the existing workload or changing its resource sizing.

## Task 1: Classify provider failures

Files: `packages/product-runtime/src/generation-failure.ts`, Copilot/OpenAI generation providers and their focused tests.

- [x] Define `GenerationFailure`, `generationFailureDetails` and `generationFailureDiagnostic` with allowlisted codes/fields and fixed public messages.
- [x] Attach provider, sanitized model, stage, step index, task kind, attempt, elapsed time and timeout to failures.
- [x] Cover timeout, incomplete task, unknown SDK error, invalid artifact and cleanup paths without retaining raw exceptions.
- [x] Run the provider tests and runtime typecheck; assert synthetic secrets are absent from serialized failure diagnostics.

## Task 2: Preserve diagnostics and record business outcomes

Files: workspace/account generation handlers, package exports, `apps/product/src/server/app.ts`, and focused tests.

- [x] Preserve typed provider failures in rejection responses while sanitizing unknown exceptions.
- [x] Log `generation.started`, deduplicated `generation.step`, and exactly one `generation.finished` event per handled generation request.
- [x] Include a server-generated diagnostic ID and HTTP request ID; expose the diagnostic ID in failure responses for support correlation.
- [x] Log terminal business status for NDJSON and JSON responses, including deadline and disconnect paths.
- [x] Assert stream HTTP 200/business 502, success, deadline, concurrent request isolation, and malicious metadata redaction in tests.

## Task 3: Retain production logs

Files: dedicated existing-environment Bicep deployment and operational documentation.

- [x] Inspect current environment configuration and supported diagnostic categories.
- [x] Prepare narrowly scoped deployment with 30-day retention and a conservative daily ingestion cap.
- [x] Activate collection and verify unrelated workload settings are unchanged.
- [ ] Query actual ingested console/system records and document request-level KQL queries.

## Task 4: Verify and deliver

- [x] Run affected tests, lint, typecheck and production build, then independent diff review.
- [ ] Commit the scoped change, open/review the pull request, and verify CI before merge.
- [ ] Verify the deployed commit and revision, healthy service, and a retrievable structured generation diagnostic.
- [ ] Report the production outcome, retention/cap, evidence locations and any remaining verification limits.

Available collaboration tools implement the independent provider and infrastructure tasks while the primary agent owns HTTP integration and final review.

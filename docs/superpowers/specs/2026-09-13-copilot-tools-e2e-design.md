# Copilot tools and complete Canvas workflows

## Current release scope

The latest user instruction authorizes integration with latest main, further optimization, PR creation targeting main, merge after successful review/checks, deployment through the existing production workflow, real production verification and an HTML results report. A new Azure session pool and a separate activation/rollback exercise are explicitly deferred. Unsupported terminals must therefore be absent from the model's advertised capabilities; native research, files, questions, editing and artifact delivery remain available. Earlier local/cloud preparation records are historical evidence, not current deployment authorization or proof of live success.

The user authorized choosing and implementing the best complete integration of the tools identified in the Copilot SDK audit. Success means useful tool execution connected to editable, persisted, previewable and downloadable Canvas results, with real end-to-end evidence. A longer allowlist alone is insufficient.

## Architecture

Keep the official Copilot SDK and the existing account connection, artifact validation, workspace revisions, and export contracts. Each generation has an owned working directory separate from runtime credentials/configuration. Seed the request, schema, pinned context and available reference documents into that directory. Native file tools read and edit these files; validated file submissions return through the same Canvas save path as direct tool submissions.

Enable native web search/fetch, selected GitHub read tools, file read/search/write, questions, skills, subagents, and relevant session cooperation helpers. The planner remains user-visible and ordered, while a task may delegate parallel work. Tool progress and source attribution reflect real execution events. Successful search and fetch evidence is associated with the task that invoked it; tool failure cannot be reported as successful research.

The SDK's current Windows process container was experimentally unable to exclude a sibling file. Therefore arbitrary terminal execution must run in a separate container, with no host mounts, credentials, network, extra capabilities, or unsandboxed fallback. Native shell interfaces use that isolated executor and synchronize only bounded regular workspace files. A configured, verified Docker execution service is a deployment prerequisite for terminal tools; absence is an explicit operation failure. File tools independently enforce canonical-path and symlink boundaries. User approval never overrides those boundaries.

Local terminal execution uses Docker. Hosted execution uses a custom Azure Dynamic Sessions pool, selected by its trusted management endpoint, with Hyper-V isolation and disabled egress. Product uses its managed identity; command processes receive neither that token nor supervisor credentials. Custom `canvas_*` terminal names avoid SDK 1.0.13 routing a same-named override to a host shell. The cloud configuration defaults to disabled and does not create paid resources until the concrete deployment is authorized.

Use a packaged Canvas skill that teaches the current artifact schema, research, validation and submission workflow. Supply explicit research/review subagents with restricted tools; parent orchestration alone submits the final artifact. Avoid loading user/global plugins, skills, credentials or instructions into a hosted tenant session.

## Interactive execution

Extend the existing NDJSON generation stream with a typed interaction event and an authenticated response endpoint. Questions support choices and free text. Permissions show a bounded operation description and allow one decision. Requests belong to the originating actor and generation; duplicates, expired requests and cross-user replies fail. Pending interactions disappear on answer, cancellation, disconnection, error or completion. Web and Desktop use the same protocol; Desktop preserves renderer/frame/request isolation. Display all pending generations, including parallel variants.

The existing single-replica deployment permits an app-scoped pending-response broker. Increasing replicas requires shared delivery and is outside this change. Existing total generation deadlines remain bounded and are reflected in interaction expiry.

## Artifact delivery

Native file editing must produce results that survive session cleanup. Support file submission of Canvas input JSON through the existing validator, and retain bounded generated source files with the result when they are deliverables. Project context and reference documents are data, not privileged instructions. Existing artifact history, keep/revert/restore, and exports remain authoritative.

Scoped AI editing must also use the authenticated requester's selected model. Persist requester identity from the trusted server boundary, never from caller-supplied intent. Edit the existing canonical document without reindexing IDs; selection/page edits preserve everything outside scope, while full-artifact edits can add or remove graph elements. Generate and validate the actual candidate before review and application. Preserve explicit candidate Preview/Apply and history; replace fixed-offset fake editing only on real account-backed routes. Queued questions use the same actor-owned interaction broker, surfaced through task polling and cancelled with the task.

Fix defects exposed by end-to-end verification: diagram exports must preserve text, arrows, shapes and complete bounds; download controls must deliver actual file bytes rather than JSON transport envelopes. Reuse one SVG geometry implementation across preview/export where feasible and provide fonts for packaged raster export.

## Acceptance

1. Existing creation, ordered planning, repair, cancellation, connection and credential isolation regressions pass.
2. Live Copilot evidence demonstrates successful search, fetch, selected GitHub reads, file discovery/read/create/edit, skill use, subagent delegation, and isolated shell execution. Assert actual tool events and terminal exit codes.
3. Browser and Desktop question/reply and permission/reply loops resume the correct generation, with denied/expired/cross-user/duplicate/cancel paths tested.
4. A generated diagram can be edited, saved, reloaded, restored from history, and exported as semantically complete SVG/PNG.
5. A generated multipage UI previews navigation and produces valid HTML/React and supported office exports; PDF/PNG use a real renderer.
6. File submissions and retained deliverables survive generation cleanup; path traversal, symlinks, cross-tenant reads, uncontrolled network/terminal access and credential exposure are rejected.
7. Repository lint, typecheck, tests and build pass on final changes. Container packaging and relevant database contracts are exercised. Record real model, browser, database and authentication evidence separately from mocked or fixture-backed checks.
8. Real Copilot scoped editing changes the requested content, supports a full-artifact addition, leaves current state unchanged during Preview, preserves unselected content/IDs/files, and persists exactly the approved candidate on Apply. Exercise account isolation, questions, cancellation, stale revisions and reopen/history.

No completion claim is justified by configuration, mock tests, file signatures, or a rendered placeholder alone. Remaining unsupported environments or missing live evidence stay explicit in the implementation record.

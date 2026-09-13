# Copilot planning and native search acceptance

Verified on 2026-09-13 with the real GitHub Copilot SDK 1.0.13 / runtime 1.0.83, model `gpt-5.4-mini`, and the existing authorized GitHub account.

| Scenario | Result |
| --- | --- |
| Chinese architecture prompt with supplied facts | Three prompt-specific TODOs completed in order; zero web searches; editable graph with four nodes and two edges. |
| Chinese SDK research and architecture prompt | Three TODOs completed in order; one successful native GitHub MCP `web_search`; five nodes, four edges, seven sources. Every displayed source matches the native result's URL citation metadata. |
| Real browser, GitHub Actions research and diagram | Three TODOs completed, nine cited sources, five rendered nodes and four edges. The saved artifact revision exactly matches the generated document; board revision advanced from zero to one. |

The browser run exercises the real React App, HTTP product adapter, Fastify project generation route with NDJSON, workspace handler, Copilot provider, BoardService, artifact save, and workspace read-back. Its Canvas identity, context, and in-memory database are isolated fixtures. Production OAuth consent and the production database were not exercised by this acceptance run. Copilot inference and web search are real in both scripts.

## Reproduce

Use an existing authorized `gh` account with Copilot access, or supply `CANVAS_COPILOT_TEST_TOKEN` privately in the process environment. Both scripts default to `gpt-5.4-mini`; override `CANVAS_COPILOT_TEST_MODEL` when needed. No extra search account or API key is required.

```powershell
pnpm exec tsx scripts/verify_copilot_workflow_live.mjs
pnpm exec tsx scripts/verify_copilot_browser_live.ts
```

Detailed local traces and generated documents are written under `output/copilot-workflow-live/`. Tokens are never saved in evidence. Native sources are read only from `JSON.parse(tool result).text.annotations[].url_citation`; synthesized answer links and search query URLs are excluded.

`pnpm verify` passed. Final checks after E2E fixes also passed: runtime tests (241), product tests (437), desktop tests (54), relevant typechecks, lint, and Web/desktop builds. Regression coverage includes out-of-order TODO completion, unavailable searches, incorrect source provenance, artifact repair, request cancellation, split UTF-8 streams, desktop request isolation, and diagram prompts that contain “web search.”

## Browser evidence

Prompt-specific TODOs while the request is running:

![Copilot executing its prompt-specific TODO plan](browser-working.png)

Completed plan, actual search sources, rendered editable diagram, and saved status:

![Completed Copilot search and saved architecture diagram](browser-completed.png)

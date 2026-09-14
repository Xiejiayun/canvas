# Native HTML Apps acceptance

Completed locally on 2026-09-14 against the working tree based on `f044a2dec41bd74a0a342477ac4196828d4430a4`. Existing unrelated workspace changes were preserved. This record is not a production deployment claim.

## Requirement audit

| Requirement | Current evidence | Result |
| --- | --- | --- |
| New Web/Mobile Apps use native source | Both provider request/build suites, deterministic native generator, real Copilot creation | Passed |
| Native layout, assets and interaction | Actual Canvas trusted mouse input increments the task count; Grid/SVG and responsive layouts rendered in browsers | Passed |
| Save, Keep, reload and durable source | Real product source editor plus isolated PostgreSQL; exact source bytes checked after reload and process restart | Passed |
| Real AI modification | Copilot `gpt-5.6-sol` edits the saved source; actual queued Candidate Preview/Apply produces the revised App | Passed |
| HTML and original-source ZIP | Actual downloads, source-byte/hash checks and both formats reopened at 1440/390 CSS px with working JavaScript | Passed |
| PNG and PDF | Actual product downloads; Chromium and Linux Firefox native entry rendering verified, including complete long pages | Passed |
| History restoration | A new revision restores the exact original source after runtime restart | Passed |
| Isolation and local resources | Browser tests cover parent/storage isolation, blocked host requests, static/dynamic assets, modules, page-relative fetch, special filenames and fragment navigation | Passed |
| Existing artifacts and desktop persistence | Existing node-UI/Diagram suites retained; Desktop SQLite save/reopen preserves native files and sidecars exactly | Passed |

## Authoritative run records

- [Real product/model result](../output/html-apps/product/result.json): `status: passed`, `mode: live-acceptance`, real GitHub Copilot, 16 completed checks. This is separate from the source-replay harness preflight.
- [Final model-created document](../output/html-apps/product/model-created.json) and [model-edited document](../output/html-apps/product/model-edited.json).
- [Final interactive HTML](../output/html-apps/product/export.html), [original source ZIP](../output/html-apps/product/export.zip), [PNG](../output/html-apps/product/export.png) and [PDF](../output/html-apps/product/export.pdf).
- [Desktop view](../output/html-apps/product/final-1440.png), [mobile view](../output/html-apps/product/final-390.png) and [visual review](../output/html-apps/product/visual-review.json).
- [Repository verification](../output/html-apps/verify-complete.log): `pnpm verify` exited 0, covering lint, typecheck, tests and Web/Desktop builds.
- [PostgreSQL storage contracts](../output/html-apps/postgres-final.log): 185/185 passed. The subsequent runtime package exposed an obsolete node-creation fixture; after explicitly retaining that fixture for legacy node-edit coverage, [runtime contracts](../output/html-apps/runtime-postgres-final.log) passed 21/21. Both PostgreSQL packages therefore have successful complete runs.
- [Linux Firefox native rendering](../output/html-apps/firefox-linux-tests.log) and [real App exports](../output/html-apps/firefox-evidence/render-evidence.json).
- [Dynamic assets in Chromium](../output/html-apps/dynamic-assets-browser-tests.log) and [Linux Firefox](../output/html-apps/dynamic-assets-firefox-tests.log).
- [Client interaction/source checks](../output/html-apps/client/report.json) and [downloaded files reopened](../output/html-apps/client/exports-reopened.json).

Google identity and selected-account metadata are explicit loopback fixtures in the real product run; real Copilot inference, product APIs, workers, browser interaction, PostgreSQL and exports are exercised. Google OAuth and production deployment were not part of this task.

## Verification details

The browser harness accounts for Playwright's coordinate error inside CSS-scaled nested iframes using measured screen coordinates. It asserts a trusted browser mouse event and the resulting App state change. An intermittent SDK frame-attachment miss can be recovered by an ordinary reload against already committed PostgreSQL state; it does not weaken iframe isolation or call authored event handlers synthetically.

Native PNG/PDF preparation uses the exact bundled initial source in an empty, network-blocked browser context. This avoids Chromium's incomplete painting below an oversized cross-process iframe. The client and downloaded HTML retain their opaque sandbox. Source/body/title geometry parity was checked on real generated desktop and mobile examples.

Supported behavior and intentional boundaries are documented in [HTML_APPS.md](HTML_APPS.md). HTML Apps remain isolated browser frontends; arbitrary DOM drag editing, npm builds and backend integration are outside this delivery.

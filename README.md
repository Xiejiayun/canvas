# Canvas

Canvas is an AI-assisted workspace for turning ideas and reference images into
editable Web/Mobile Apps and diagrams. Generate a first version, refine it on an
infinite canvas, compare drafts, keep useful versions, and export the result.
The project includes a browser application, Windows and macOS desktop clients,
and APIs for workflow and agent integrations.

[Getting started](#getting-started) · [Model connections](#model-connections) ·
[Architecture](#architecture-and-repository-layout) ·
[Development](#development-and-verification) ·
[Releases](#versions-and-deployment) · [Documentation](#documentation)

## What you can do

- **Create and refine Apps.** Generate native HTML/CSS/JavaScript from a prompt
  or image reference. Choose Design for static layouts or Prototype for working
  interactions; Auto defaults new Web/Mobile Apps to Prototype.
- **Generate native Posters and 3D Scenes.** Describe a poster or 3D scene in the
  home or Canvas composer. These requests create editable Poster layers or Scene
  geometry, with their native editors, instead of falling back to a diagram.
  Choose Poster or 3D Scene in the output selector to set the type explicitly;
  Auto infers it from the prompt, while the App options select Design or Prototype.
  Output choices apply to the current brief. After submitting from Home, editing
  the brief returns the output to Auto unless you choose a type again; an unchanged
  retained request keeps its original type for retry. The Canvas composer returns
  to Auto when its submitted draft is acknowledged and cleared.
  Text briefs use built-in fonts, vector artwork, parametric 3D sources and
  verified quality-object meshes;
  attached-image generation is currently rejected explicitly. Add imported media
  through the native editor. Generated geometry requires human review and is not
  certified for construction or manufacturing. Empty or wrong-kind results fail validation. Hosted
  generation retains a native checkpoint before checking or saving a candidate.
  With the browser runner configured, Web generation checks actual PNG exports
  for blank output and Poster text overflow/missing glyphs. Repairs receive the
  affected page/text-layer IDs and measured heights
  from all failing pages before a rendering repair attempt. OpenAI-compatible and
  Copilot providers also review each actual PNG against the pinned brief, with
  up to two separate visual repair attempts. Resume reuses the saved candidate
  and matching private rejection feedback. Generation, edits and reviews preserve
  supplied facts unless explicitly corrected; saved-source variants pass the
  original document separately so a candidate cannot substantiate its own new
  claims. Explicit fictional/demo content remains supported. Other runtimes
  explicitly mark unavailable checks as skipped; a configured model's failed
  image review retains the draft for retry. Model review still needs human
  acceptance and does not certify factual accuracy or physical dimensions; see the
  [quality milestones](docs/PRODUCT_MILESTONES.md).
  For a stopped Web task with a saved native candidate, its initiating editor can
  choose **Open saved draft** to continue in the native editor without another
  model call. Failed checks remain visible; saving the draft does not certify
  its quality. The existing candidate becomes one recoverable, editable version.
  In signed-in Web, select a saved Poster or Scene and choose **2 variants**
  with two enabled models. Each alternative starts from that fixed version,
  including existing images, uploaded fonts and imported GLBs, and saves an
  independent resource manifest and source/model lineage. Save and close the
  native editor first. Retry or manual takeover retains the same source even
  if its original head changes. New quality-object assets use trusted recipe
  compilation, verified GLB bytes and actor-scoped upload receipts; models cannot
  invent resource references.
- **Model with Scene.** Enable complete modeling in an existing Scene to use
  named dimensions, constrained sketches, extrusion/revolve, bounded Boolean
  solids, reusable components, prismatic/revolute assembly, interference checks,
  room/workstation layouts and orthographic cameras. Upgrade is undoable and
  saving preserves the previous revision. Export visual GLB with audit reports,
  certified closed solids as binary STL, or all editing sources as native ZIP.
  See [Scene 1.4](docs/SCENE_1_4.md) for compatibility and geometry limits.
- **Edit the actual artifact.** Change page content and styling visually, edit
  source files, or ask Canvas for a scoped change. Preview interactions in a
  sandbox and select desktop/mobile viewports and device frames.
- **Work across a canvas.** Keep Apps and diagrams together, organize recent
  canvases, compare drafts, and use Undo/Redo and Keep/history where supported
  by the runtime. Press `Ctrl+K` (`⌘K` on Mac) to focus Canvas Chat. If you
  move to a task recovery button, `Enter` activates that button and leaves
  your unsent prompt intact. If you return Home or sign out with unsent text,
  images, or pinned references, Canvas asks before discarding them. Cancel to
  keep the draft and its current target. When you close the desktop window,
  Canvas saves the workspace first, then asks whether to discard unsent input.
  Choose **Keep editing** to return to the draft. **File → New Canvas**
  (`Ctrl+N` or `⌘N`) also checks for unsent changes. Cancel to stay on the
  current canvas. Close an open native editor or resolve unsaved HTML edits
  before switching.
  After panning or zooming, press `Enter` with a diagram selected
  or double-click its title bar to center it again. The selection outline follows
  the selected card, not the last card you centered. **New Poster**, **New Scene**,
  and placing or forking a project resource select the new card unless you change
  or clear the selection while it loads.
  In signed-in Web, HTML App version history also keeps your personal usable /
  needs-changes decision for the selected saved version. New revisions start
  unreviewed; other editors keep their own decisions. Preview the selected version
  before reviewing, since the canvas may show a different one.
- **Comment on a canvas.** Choose **Place comment** or press `C` to reveal
  the canvas. Select a spot or a surface to add a comment. **Cancel** or
  `Escape` returns to your discussions without placing a comment.
  On short screens, scroll the panel to reach the reply box. Long threads
  scroll separately. Closing Comments keeps unfinished replies and the
  new comment at its chosen location in this workspace. Sending clears only
  the submitted draft. You can keep typing or switch discussions while it
  saves. A new comment opens when posted unless you selected a discussion
  in the meantime. Use **Cancel new comment** to discard an unsent comment
  before choosing another location. If discussions fail to load, choose
  **Retry loading comments** without leaving your drafts.
- **Edit Project Memory.** Closing the drawer keeps unsaved changes in the
  current workspace. You can keep typing while a revision saves. If another
  revision conflicts, copy your edits before choosing **Reset edits** to review
  the latest loaded revision. Leaving the workspace discards unsaved edits
  after confirmation.
- **Connect workflows.** Build graphs of input, source, list/table, generation,
  review, and export blocks. Supported server workflows also have scheduling
  and signed webhooks. Switching to Canvas keeps an unsaved workflow in memory.
  Save it before creating or selecting another graph. Leaving the workspace or
  signing out asks before discarding unsaved workflow changes. If the list
  fails to load, use **Retry loading workflows** without leaving the canvas.
- **Keep work available.** Signed-in Web sessions use PostgreSQL; desktop
  sessions use local SQLite. Supported Web generation requests save checkpoints
  so interrupted work can be resumed from its last persisted step.
  If Canvas cannot reach the service or read a complete session response on
  the web, keep the tab open. Choose **Retry session check** after reconnecting
  or switch back to the tab to check access again. You can also retry if the
  initial session or sign-in settings check fails. Canvas hides the workspace
  and keeps Home, Canvas Chat,
  Project Memory, and workflow drafts in that tab until it verifies the same
  account and project. During a check, the browser can still warn before
  you close the tab. If membership verification fails, cancel **Sign out**
  and choose **Try again** to keep editing after access is confirmed.
  Signing out, losing access, or switching accounts
  clears those unsent drafts. If you were attaching images
  in Canvas Chat or on Home, wait for the upload to finish before sending.
  Confirmed images stay attached. If an upload fails, add the missing images
  again. Reloading or closing the tab can discard unsaved changes.
  Home shows the four most recent canvases. Open **全部画布** for the full
  collection or **已收藏** for starred canvases. Press `Ctrl/Cmd+K` on Home to
  search, `Esc` to return to your draft, and `Ctrl/Cmd+Enter` to submit it.
  If you lose project edit permission but retain access, you can still
  search, star, and open existing canvases. On Home you can copy draft text
  and see attached images. Keep the tab open to resume editing when your
  permission returns. Creating a canvas and uploading images require edit access.
  In the Home menu, use `Tab` or `Shift+Tab` to choose an action and `Enter`
  to activate it. `Esc` returns focus to the menu button. **新建画布** places
  focus in the creation prompt once you confirm any draft discard.
  Home cards show saved Poster and Scene previews using their actual resources.
  Previews follow the selected category and saved revision; a failed preview has
  a separate retry action, while unfinished generation remains visible.
  If deleting a canvas fails, the confirmation stays open with keyboard focus
  on **取消**. Choose **删除画布** again to retry.
  If a panel fails to load, **重试加载** keeps the current page and keyboard
  focus on the retry button while it waits. If retry fails, save your edits
  before choosing **重新加载页面**.
- **Export and integrate.** Download HTML or a source ZIP with referenced
  resources and license notices. Saved server revisions support PNG/PDF export.
  TypeScript/Python SDKs and an MCP server expose workflow, agent, and artifact
  operations.

Generated Apps contain browser-ready frontend source. JSX/TypeScript and npm
dependencies must be compiled before import; Canvas does not run an arbitrary
package build or provision an App's business backend. Workflow execution depends
on the configured provider and account capabilities. See [HTML Apps](docs/HTML_APPS.md)
and [personal workspace capabilities](docs/GOOGLE_AUTH.md) for the supported scope.

## Getting started

### Prerequisites

- **Node.js 24 or newer**; CI uses Node.js 24.
- **pnpm 10.33.0**, pinned by the root `packageManager` field.
- **Python 3.11 or newer**, available as `python`, for the Python SDK and full
  workspace build/test commands.
- **PostgreSQL** for the full Product server. Repository database tests use
  PostgreSQL 16 through Docker/Testcontainers or an isolated native local server.
- **Playwright browsers** for browser tests and Browser Runner rendering.
  The basic Vite interface does not require a database or browser installation.

```sh
git clone https://github.com/Xiejiayun/canvas.git
cd canvas
npm install --global pnpm@10.33.0
pnpm install --frozen-lockfile
```

Choose the runtime that matches your work:

| Runtime | Start | Data and capabilities |
| --- | --- | --- |
| UI development | `pnpm dev` | Vite at `http://localhost:5173`; development UI and model endpoints, without the full authenticated server. |
| Full Web application | Build and start as described below | Fastify at `http://127.0.0.1:3000`; PostgreSQL-backed sessions, APIs, workers, and authentication. |
| Desktop | `pnpm desktop:dev` | Electron with local SQLite sessions and encrypted local model credentials. |
| Your own Agent | `pnpm build:mcp`, then configure the stdio server below | Independent local SQLite workspace, no web sign-in, Product server, or Canvas model provider required. |

### Canvas in your Agent

After installing the workspace, run `pnpm build:mcp`. For local screenshots,
interaction tests and rendered exports, also run
`pnpm --filter @societas/mcp exec playwright install chromium`.
Set your MCP host's command to `node` with the **absolute** path to
`apps/mcp/dist/stdio.js` and `--local` as arguments. Ask the Agent to call
`open_canvas`. Hosts with MCP Apps support show the workbench inline; other
hosts can work directly with the tools and JSON resources.

This workspace is separate from Desktop and hosted projects. To work on a
hosted project without a browser session, use `--project` with a project API
token or the authenticated HTTP endpoint. See the [MCP setup and examples](apps/mcp/README.md).

### UI development

```sh
pnpm dev
```

Open [localhost:5173](http://localhost:5173). This mode bypasses the server sign-in
gate and uses a fixture workspace rather than durable server saves. Its model
connection is held in memory and is lost on refresh. Configure an
OpenAI-compatible connection in **Model Settings** to use a model. Web/Mobile
HTML generation also requires the [Browser Runner](#browser-runner) environment
variables in the Vite process; a working model connection alone is insufficient.
Use the full server to develop authenticated persistence and API flows.

The shared UI tokens in `apps/product/src/client/styles.css` define typography,
corner radii, color, focus, and elevation. Keep editor chrome scoped to the host:
changing the Canvas theme must not restyle a user's App, Poster, or Scene.

### Full Product server

Create a local PostgreSQL database, then create an ignored `.env` file in the
repository root with your connection details. This example assumes the database
and role already exist:

```dotenv
DATABASE_URL=postgresql://canvas:canvas@127.0.0.1:5432/canvas
NODE_ENV=development
HOST=127.0.0.1
PORT=3000
PRODUCT_PUBLIC_ORIGIN=http://127.0.0.1:3000
DEV_AUTH_ENABLED=true
PROVIDER_MODE=fake
```

From the repository root:

```sh
pnpm artifacts:prepare
pnpm --filter @societas/product build
node --env-file=.env apps/product/dist/server/index.js
```

Open [127.0.0.1:3000](http://127.0.0.1:3000). Startup applies database migrations
and prepares the development workspace. `/health` reports process health;
`/ready` reports runtime readiness. Development authentication is for local
use, and `PROVIDER_MODE=fake` supplies a deterministic service provider rather
than live model inference.

`pnpm start` starts the same built server when its environment is already set.
It does **not** load the root `.env` automatically. Server defaults and validation
live in [runtime configuration](packages/product-runtime/src/config.ts).
For real Google login, personal workspaces, and production requirements, follow
the [Google authentication guide](docs/GOOGLE_AUTH.md).

Live collaboration shares the server's write budget with edits. The Web client
batches cursor, viewport, selection and activity changes for 120 ms, then spaces
successive batches at least 750 ms apart. Each batch sends the latest state.
Joining, leaving and the eight-second heartbeat are separate. Leaving the canvas
cancels queued updates and clears collaborators, cursors and running job badges.
Rejoining waits for fresh snapshots before showing them or offering to follow a
collaborator. The server still enforces its per-IP limits across tabs.

### Browser Runner

Browser Runner provides isolated HTML inspection and server-side rendering/export.
It is required for new Web/Mobile HTML generation in the Web and Vite runtimes.
Desktop uses its own Electron HTML inspector.

```sh
pnpm --filter @societas/browser-runner exec playwright install chromium firefox
pnpm --filter @societas/browser-runner build
```

On Linux, add `--with-deps` to the browser installation command when system
libraries are missing. Create a private file containing a random shared token
of at least 24 characters, and use an absolute path to that file:

| Process | Environment |
| --- | --- |
| Browser Runner | `HOST=127.0.0.1`, `PORT=3200`, `BROWSER_RUNNER_TOKEN_FILE=<absolute token-file path>` |
| Product or Vite | `BROWSER_RUNNER_URL=http://127.0.0.1:3200`, `BROWSER_RUNNER_TOKEN_FILE=<same absolute token-file path>` |

With the runner's environment set, start it in a separate terminal:

```sh
pnpm --filter @societas/browser-runner start
```

Add the Product variables to the root `.env` when using the full-server command
above. For `pnpm dev`, set them in the shell before starting Vite: its server-side
generation middleware reads `process.env`. Keep the runner token private and
bind local development services to loopback. Diagram rendering also requires
`rsvg-convert` from librsvg; the [Browser Runner image](Dockerfile.browser-runner)
includes that dependency. Production runs the runner as a private sidecar.

### Desktop

```sh
pnpm desktop:dev
```

Local editing and saved sessions work without sign-in. Local model connections
support OpenAI-compatible Chat Completions and Responses APIs. A connected
GitHub Copilot account uses the configured Canvas account server and requires
internet access.

Build Windows packages on Windows with `pnpm desktop:package:windows`, or macOS
packages on macOS with `pnpm desktop:package:macos`. The current macOS artifacts
use ad-hoc signing and are not notarized. Cloud synchronization is not complete;
desktop has local sessions and a sync outbox, and server-only collaboration and
workflow features remain capability-gated. See the [Windows](docs/DESKTOP_WINDOWS.md)
and [macOS](docs/DESKTOP_MAC.md) guides for setup, packaging, and platform limits.

## Model connections

| Connection | Setup and scope |
| --- | --- |
| OpenAI-compatible | Enter the base URL, model, API type, and optional key in Model Settings. Loopback HTTP is supported for local models; remote endpoints use HTTPS. |
| GitHub Copilot | Sign into Canvas with Google, connect GitHub, select an entitled model, and test the connection. The server must have the OAuth App and credential encryption configured. |
| Service provider | `PROVIDER_MODE=fake` is the local deterministic default. `aerial` requires its endpoint, credential file, and Browser Runner; it serves explicitly configured service workflows. |

In the Web app, Model Settings keeps keyboard focus inside the modal while it is
open. Escape closes it and returns focus to the control that opened it; the
creation prompt remains available to continue after setup.

Account model credentials are stored encrypted by the Product server; local
desktop keys use Electron `safeStorage`. Saving an account connection with an
API key requires `MODEL_CONNECTION_ENCRYPTION_KEY_FILE`, including in development.
The Canvas backend receives and uses the user's Copilot credentials for server
generation. OAuth client secrets are server configuration, not frontend or
desktop build settings.

Personal model connections support interactive Canvas generation/editing and
Workflow Diagram/Prototype blocks, and AI List/Table from supplied context through
OpenAI Responses, Chat Completions, or selected GitHub Copilot. Personal Table Web
search, Research, Deep Research, Browser, AI image operations, and folder synthesis
remain unsupported. Local Image crop, adjustments and non-generative expansion
work on uploaded images without a model connection; manual List/Table editing
remains available. See [Google authentication](docs/GOOGLE_AUTH.md)
and [GitHub Copilot](docs/GITHUB_COPILOT.md) for account, provider, and OAuth details.

## Architecture and repository layout

The Web and desktop applications share the React editor and artifact contracts.
The hosted Product runtime owns authenticated persistence and background work;
the desktop main process owns local persistence and credentials.

```mermaid
flowchart LR
  Web[Web editor] --> Product[Product API and workers]
  SDK[TypeScript / Python SDKs] --> Product
  MCP[Canvas MCP / MCP Apps] -->|Project token| Product
  MCP -->|Local stdio| LocalMCP[(Agent SQLite)]
  Product --> DB[(PostgreSQL)]
  Product --> Runner[Browser Runner]
  Product --> Models[Configured model providers]
  Desktop[Electron desktop] --> Local[(SQLite and encrypted credentials)]
  Desktop --> Models
  Desktop -->|Account Copilot| Product
```

| Path | Responsibility |
| --- | --- |
| [`apps/product`](apps/product) | React/Vite editor, Fastify HTTP server, authentication, and Web APIs. |
| [`apps/desktop`](apps/desktop) | Electron main/preload processes, local sessions, native integration, and packaging. |
| [`apps/browser-runner`](apps/browser-runner) | Playwright browser sessions, HTML inspection, and artifact rendering. |
| [`apps/mcp`](apps/mcp) | MCP Apps workbench, local stdio workspace, and project tools over stdio or Streamable HTTP. |
| [`packages/product-runtime`](packages/product-runtime) | Runtime composition, generation providers, workflows, persistence wiring, and workers. |
| [`packages/prototype-artifacts`](packages/prototype-artifacts), [`packages/artifacts`](packages/artifacts) | HTML/UI/diagram documents, artifact revisions, validation, and render/export contracts. |
| [`packages/board-schema`](packages/board-schema), [`packages/operations`](packages/operations), [`packages/workflow-graph`](packages/workflow-graph) | Board structure, commands, and workflow definitions. |
| [`packages/persistence-postgres`](packages/persistence-postgres), [`packages/persistence-ports`](packages/persistence-ports) | Migrations, database adapters, and storage interfaces. |
| Other [`packages`](packages) | Agent lifecycle, candidate preview/apply, undo/redo, context, presence, and outbox services. |
| [`packages/canvas-sdk`](packages/canvas-sdk), [`packages/canvas-sdk-python`](packages/canvas-sdk-python) | Typed client SDKs. |
| [`scripts`](scripts) | Verification, acceptance evidence, performance, versioning, and deployment tools. |
| [`infra/azure`](infra/azure), [`scripts`](scripts) | Infrastructure templates, local CI, release preparation, and deployment tools. |
| [`docs`](docs) | Feature contracts, operating guides, design decisions, and acceptance evidence. |

## Development and verification

Run commands from the repository root. Install the Playwright browsers above
before running browser tests. PostgreSQL integration tests require Docker or the
isolated native PostgreSQL setup in [local CI](docs/LOCAL_CI.md). GitHub Actions
checks pull requests. The complete local gate also runs both full PostgreSQL
suites and root E2E; a green PR is not a local publication receipt.

| Command | Checks or output |
| --- | --- |
| `pnpm version:check` | Root, Product, and desktop version consistency. |
| `pnpm lint` | ESLint across apps, packages, and repository scripts. |
| `pnpm typecheck` | Workspace TypeScript checks. |
| `pnpm test` | Version, Azure/CI script, documentation, performance-unit, and workspace tests. |
| `pnpm build` | Prepare compiled artifact packages, then build workspace consumers. |
| `pnpm verify` | Version check, lint, typecheck, tests, and build in sequence. |
| `pnpm test:postgres` | PostgreSQL persistence and runtime integration contracts. |
| `pnpm performance:canvas` | Renderer performance acceptance and evidence. |
| `pnpm test:e2e` | Scene modeling, browser sessions, generation recovery, native artifacts, personal workflows, reviews, local images, and desktop recovery. |
| `pnpm ci:local` | All required local stages, with source-bound receipt and logs. |
| `pnpm ci:verify` | Verify a clean, unchanged commit and its successful local CI evidence. |

`pnpm verify` does not include `pnpm test:postgres` or the standalone renderer
performance run. Use `pnpm ci:local` for the complete gate, including browser
E2E. Container image builds, smoke checks, and vulnerability scans are separate
release checks. A successful local source check alone does not prove that the
Linux production images work. See [local CI](docs/LOCAL_CI.md) for reproducible
setup and evidence retention.

For a focused change, run `pnpm artifacts:prepare` before a consumer package's
script, for example `pnpm --filter @societas/product typecheck`. Installation only
links dependencies; it does not compile Poster. Root build, test, typecheck, E2E,
performance and development commands prepare the compiled boundary explicitly.
pnpm synchronizes generated files into injected workspace copies after `build`.
Feature guides document their browser
acceptance scripts and write evidence under ignored `output/` directories.
Tests using controlled providers prove their stated behavior; live OAuth and
model inference require separately configured accounts.

## Versions and deployment

The root [`package.json`](package.json) is the product version source. Product
and desktop package versions stay synchronized, and the Web UI displays that
version in the Home footer and in the `canvas-version` meta tag.

### Release flow

**Merging to `main` can start a production rollout**, including for docs-only
changes. Check the runs separately:

1. [CI](.github/workflows/ci.yml) validates PRs without publishing images or
   deploying. Its `verify` job requires all six validation and image jobs.
2. On a push to `main`, [Prepare Canvas release](.github/workflows/prepare-canvas-release.yml)
   prepares or reuses a release commit. An unchanged version gets a patch bump;
   a higher version is retained and a downgrade is rejected. Preparation
   dispatches CI with the exact prepared SHA, which can differ from the merge SHA.
   If the CLI reports HTTP 502, 503 or 504 while reading that run or its jobs,
   preparation retries the same watch after 10 and 20 seconds. It never restarts
   CI or retries a deployment. A failed or cancelled run still stops the release.
3. After that CI run succeeds, preparation dispatches [Deploy Canvas](.github/workflows/deploy-canvas.yml)
   only if the release is still current. Deployment rechecks `main` and uses
   the verified image digests. Superseded releases can be skipped. Check the
   deployment summary and serving version, not just the CI or preparation result.

### Local publication

Coordinate with the hosted release before publishing manually. For the separate
[local publication procedure](docs/LOCAL_RELEASE.md):

1. Select a release version higher than both repository and production versions.
   Investigate an unknown production source before replacing it.
2. Commit the intended changes and run `pnpm ci:local` and `pnpm ci:verify`.
   Retain the receipt and logs and report the actual results with the PR.
3. Validate the exact source selected for publication. A merge that changes the
   commit invalidates the previous receipt and requires a new complete local run.
4. Build and verify Product and Browser Runner images from that source, recording
   immutable digests and their validation evidence. Drain active generations,
   update the existing Azure app, and verify its readiness, public routes, and
   product version. Preserve the previous deployment for rollback.

Select the version explicitly before the final local CI run:

| Release | Command | Example |
| --- | --- | --- |
| Patch | `pnpm version:patch` | `1.0.9` → `1.0.10` |
| Stage | `pnpm version:minor` | `1.0.9` → `1.1.0` |
| Milestone | `pnpm version:major` | `1.4.2` → `2.0.0` |

Commit all three version manifests together. Reuse an unchanged source's version
for validation and deployment retries. Desktop release tags must match the
product version: `desktop-v<version>` for Windows and
`desktop-mac-v<version>` for macOS.

### Deployment checklist

1. Confirm the intended version and run the release checks. Version consistency
   alone does not prove that a new release incremented its version.
2. Confirm the release CI run or the local publication receipt, image validation,
   and deployment results. A failed rollout can require manual recovery; do not
   assume the previous template or database was restored.
3. Verify the website's displayed version, deployed commit/images, and health.
4. Include the version, source commit, deployed revision, and verification result
   in the deployment handoff.

The existing-app release workflow is separate from the manual Azure foundation
bootstrap. Use [local publication](docs/LOCAL_RELEASE.md) for the plan, ACR image
checks, and deployment commands; use [generation deployment](docs/GENERATION_DEPLOYMENT.md) for drain,
rollback, and the one-time legacy bootstrap procedure; use the
[Azure infrastructure guide](infra/azure/README.md) for a new environment.

## Documentation

| Topic | Guide |
| --- | --- |
| Native Apps, content/source editing, design resources, exports | [HTML Apps](docs/HTML_APPS.md) |
| UI-node prototypes, diagrams, and reference experiences | [Web/Mobile prototypes](docs/WEB_MOBILE_PROTOTYPES.md) |
| Design guidance used during generation | [UI UX Pro Max](docs/UI_UX_PRO_MAX.md) |
| Product task trials, three-state outcomes, human acceptance criteria and baselines | [Task evaluation](docs/PRODUCT_TASK_EVALUATION.md) |
| Google login, personal workspaces, account capabilities | [Google authentication](docs/GOOGLE_AUTH.md) |
| GitHub connection, models, credential handling | [GitHub Copilot](docs/GITHUB_COPILOT.md) |
| Interrupted Web generation and checkpoints | [Generation recovery](docs/GENERATION_RECOVERY.md) |
| Windows and macOS setup and packaging | [Windows](docs/DESKTOP_WINDOWS.md) · [macOS](docs/DESKTOP_MAC.md) |
| Workflow schedules and signed outbound delivery | [Scheduled runs](docs/SCHEDULED_RUNS.md) · [Webhooks](docs/WEBHOOKS.md) |
| Programmatic access | [TypeScript SDK](packages/canvas-sdk/README.md) · [Python SDK](packages/canvas-sdk-python/README.md) · [MCP server](apps/mcp/README.md) |
| New Azure infrastructure and repository resource contract | [Azure setup](infra/azure/README.md) · [Resources](docs/AZURE_RESOURCES.md) |
| Release drain and retained generation logs | [Generation deployment](docs/GENERATION_DEPLOYMENT.md) · [Azure diagnostics](infra/azure/DIAGNOSTICS.md) |
| Cloudflare DNS, Azure HTTPS, and Google callbacks | [Illustrated Chinese guide](docs/CUSTOM_DOMAIN_CLOUDFLARE_AZURE.zh-CN.md) |
| Historical plans, acceptance records, evidence retention and restart comparison | [Documentation and evidence lifecycle](docs/EVIDENCE.md) |

## License

Canvas is licensed under the [MIT License](LICENSE). Bundled design resources
retain their upstream licenses; see the [asset notices](packages/product-runtime/assets/html-design/LICENSES.md)
and [UI UX Pro Max license](packages/product-runtime/assets/ui-ux-pro-max/LICENSE).
Preserve applicable notices when redistributing generated or exported resources.

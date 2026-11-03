# Browser Runner

The authenticated internal runner handles browser sessions, HTML/UI rendering,
diagrams, and native Poster/Scene rendering. Project and revision authorization
belongs to Product Runtime; possession of a resource hash never grants access.

## Native exports

`POST /v1/native-renders` accepts the closed `NativeRenderRequest` protocol:
a fixed saved native document, exact resource references and bytes, canonical
SHA-256 hashes for source/manifest/options, an output selection, and a byte budget.
It revalidates the native domain and actual image/font/GLB bytes before rendering.
It accepts no document URL, executable code, browser options, or filesystem path.

Supported output is Poster PNG/JPEG (1× or 2×), SVG, and ordered multi-page PDF;
Scene PNG from a saved view and GLB geometry/materials. PDF v1 uses the existing
screen/RGB defaults, ordered unique page IDs and quality 0.1–1. Preflight risks
and required batches return structured `needs_confirmation` / `needs_batches`
errors with details; the runner never accepts those warnings automatically.
Native `.poster` / `.scene.zip` archives are assembled by Runtime without a browser.

The request body is at most 20 MiB, the document at most 1 MiB, resources at most
6 MiB for Poster or 12 MiB for Scene (8 MiB each), and output at most 16 MiB.
Existing native complexity and pixel budgets still apply. Concurrency is 1–4
(`BROWSER_RUNNER_MAX_NATIVE_RENDERS`, default 2); admission reserves capacity
before reading the body and returns 503 when full. Durable jobs own job retries.
The renderer timeout defaults to 60 seconds. Disconnects, cancellation, timeout
and shutdown close the request context and release its capacity.

For Chromium Scene PNG only, confirmed WebGL context loss in a connected, active
viewport during readiness/camera/encoding gets one recovery attempt after the
failed context closes. The new isolated context uses the same admitted document,
resources and options, the same capacity slot, and the original request deadline.
The first failure's bounded diagnostics are logged as
`native_scene_png_context_loss_recovery`; a second failure remains an error with
its diagnostics. Other render errors, disposed/disconnected viewports, cancellation,
timeouts, and non-PNG formats do not trigger recovery. This handles transient loss;
it does not establish or fix the browser/driver cause of that loss.

`BROWSER_RUNNER_NATIVE_ENGINE` explicitly selects `chromium` (development default,
including Windows) or `firefox` (the production Dockerfile). There is no automatic
engine fallback. Chromium uses fresh contexts and software SwiftShader; Firefox
uses one process/profile and authenticated local Xvfb display per export, with
Mesa llvmpipe for WebGL2. Firefox retains content sandbox level 6 and the original
UI renderer remains headless. Both engines use filtered environments and load only
exact packaged modules/fonts/WASM from a fixed synthetic HTTPS origin. External
HTTP, files, WebSockets and unexpected contexts are blocked. Cancellation and
shutdown await browser cleanup; Firefox also releases its private display.

Linux renders verify content-process `NoNewPrivs`, seccomp filter counts greater
than the browser's baseline and zero capabilities before and after rendering.
Missing kernel sandbox fields fail closed. Firefox requires Linux; Chromium
rejects disabled sandbox flags. Renderer identities are `canvas-native-chromium@1`
and `canvas-native-firefox-bidi@1`, respectively.
The output layer removes Firefox's varying PNG `deBG` ancillary chunk while
preserving image, color and compression bytes, so fixed PNG exports are repeatable.

The response echoes all fixed input hashes and includes output bytes/hash,
format-specific dimensions/page count, and `rendererVersion`. Poster also
includes `fontSetHash` covering pinned builtin font identities, text-runtime
identity, and captured user font sources. These fields support provenance and
diagnosis; they do not promise byte identity across different renderer versions.

## Build and verification

Run the workspace `artifacts:prepare`, then this package's `build`, `typecheck`,
`lint`, and `test`. The build emits the Node service plus `dist/native-renderer/`
(the browser entry, fixed assets and PDF chunks) and `dist/native-smoke.js`.
All three must be included in the deployed package, together with installed
poster-core assets needed for Node font admission.

The existing `scripts/verify_ui_renderer.mjs` image gate retains its Firefox
checks and invokes the compiled native smoke. It requires Linux/nonroot execution
and tests all six native formats, actual user-font/GLB resources, ordered PDF,
fixed-resource integrity, forbidden network access, cancellation and renderer
process cleanup. A failed native assertion fails that same release gate.
The local `native-packaged.test.ts` exercises the compiled Node service; on Windows
its report explicitly leaves Linux sandbox/cancellation-process verification
false. Windows success is not a substitute for the Linux image gate.

Native tests write actual outputs and reports to `output/native-server-exports`.

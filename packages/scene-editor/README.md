# Canvas native Scene editor

`SceneEditor` and `ScenePreview` are ordinary React components extracted from the
pinned upstream Scene v1–v10 editor. Canvas owns the React root, authorization,
resource persistence, revision CAS, Placement identity and draft storage.

## Host integration

`SceneEditor` requires direct `SceneDocument` content, string `revisionId`,
`placementId`, and four host ports:

- `resolveResource(reference)` reads a resource in the authorized project/revision.
  It receives the complete Canvas reference; SHA-256 and GLB metadata are checked
  before a private byte copy enters the renderer.
- `stageResource({asset, bytes, sha256})` uploads original GLB bytes and returns
  `{kind: 'canvas-resource', hash: 'sha256:…', mediaType, sizeBytes}`. It does not
  publish a version. The editor checks the returned identity before calling CAS.
- `onSave(content, {placementId, baseRevisionId, editSequence})` atomically
  commits the revision and updates its Placement pin. Return the real string
  `{revisionId}`. Editing is disabled while this native Scene save is in flight.
- `onDraftChange(content, {draft, dirty, resourceState, placementId,
  baseRevisionId, editSequence})` persists the recoverable envelope. Always store
  `draft`, even when `content` is null. `local-only` means original pending GLB
  bytes are retained but no formal resource reference exists. Journaling never
  uploads resources; preview content is optional and is never a formal revision.

Optional props: `initialDraft`, `title`, `readOnly`, `active`, `download`,
`onDirtyChange`, `onSelectionChange`, `onComment`, `markers`, `onMarkerSelect`,
and `onError`. Comment markers carry exact `revisionId` and stable `nodeId`;
markers from other revisions are not projected onto the current scene.

Set `showSaveAction={false}` when the host supplies the version-save button.
Ctrl+S and the ref's `save()` remain available through the same authorized port.
Native **导出当前内容** exports the open scene and pending imported assets without
creating a saved version. Canvas's **导出已保存版本** uses its pinned revision.

The ref exposes `save()`, `flushDraft()`, synchronous `captureDraft()`,
`canClose()`, `export('png'|'glb'|'stl'|'scene')` and `focusNode(nodeId)`. Before closing
or switching, respect `canClose()` and await `flushDraft()`. Uncommitted field,
IME and transform gestures must finish first. During initialization, capture
returns the original envelope. An unreadable or mismatched draft is retained;
capture throws instead of writing a clean replacement. Read-only sessions can
display an explicit draft but never journal or save it. Immutable history views
should omit `initialDraft`.

Each session belongs to one Placement. Key remounts by Placement and host session
generation. `editSequence` is local to this editor session; the host must enforce
its own generation and monotonic checkpoint ordering so an old cleanup callback
cannot overwrite a newly opened session. Always retain the original envelope if
capture or persistence fails. A new external revision preserves dirty input and
requires explicit conflict handling. Rebase is allowed only after replaying the
complete local operation journal proves it recreates the current local document.

`ScenePreview` takes `content`, `revisionId`, `placementId`, `resolveResource`
and optional `onError`. It renders the real model without write ports or board
keyboard ownership. A resource resolver remains necessary for committed models.

## Preserved behavior and limits

The native editor retains primitive geometry, transforms, object hierarchy,
group/reparent/duplicate/delete, materials, lights, saved views, desktop example,
static GLB import, missing-model recovery, PNG, GLB and portable `.scene.zip`
export/import. Portable packages keep object identities and original model bytes;
imported resources are staged by the destination host before formal save.

Undo/redo retains up to 100 operations while open. The native Scene draft format
stores the current document and pending original GLB bytes, not the entire undo
history. Reopening offers one undo back to the formal base. Already committed
assets are resolved by the host; unlike pending imports, their offline availability
depends on the host's resource cache. No offline guarantee is made for those bytes.

The core budgets remain: 500 nodes, 200,000 triangles, 12 MiB committed model
bytes, 8 MiB per GLB, 8 MiB uncompressed draft ZIP, 16 MiB download, 64 MiB decoded
textures, 2048px texture dimensions, four lights and one shadow light. Imports
must also fit the complete draft ZIP (document and ZIP overhead included), so an
otherwise valid model near 8 MiB or a large native package may be rejected before
mutation. The original file and current scene remain available. No silent asset
drop, proxy model, system-font replacement or fake upload reference is used.

The editor supports precision transforms and snapping, alignment and arrays,
named dimensions, sketches and linear constraints, extrusion and revolve,
bounded Boolean solids, reusable components, prismatic/revolute assembly,
interference analysis, and parameterized rooms, workstations and clearance zones.
Orthographic views are persisted in v10. Presentation lighting, physical surface
presets and three bundled living-room palettes are included.

## Viewport workflow

- At editor widths up to 640px, modeling tools use a separate row so that
  undo, redo and focus remain reachable without scrolling the toolbar.
- In an empty scene, scroll between the view controls, starter actions and
  inspection tools when the editor is short. Loading a model restores the
  regular camera and inspection overlays.
- **绘制实体** (v3+) draws on XZ, XY, YZ or a picked mesh face. Click to place,
  size by two points, or draw a closed polygon. Use **撤回一点** for a vertex,
  **创建实体** for one atomic edit, and **取消绘制** to discard a preview.
  **向工作面背侧拉伸** places the new solid behind the plane. This does not cut
  an existing object. Use explicit Boolean operations for that in v6+.
- Search the object tree by name, including a child's ancestors. Shift/Ctrl/Cmd
  toggles membership in the selection. Jump to **轮廓与拉伸** in the inspector to
  edit the selected source. The **世界 / 局部** switch changes the transform
  widget; snapping and axis locks still use world translation.
- **保存当前视角** updates the default camera. **另存为新视角** adds a bookmark
  without overwriting it (up to 64 views including the default). Only v10 can
  persist orthographic views. Grid and inspection modes are local to the editor.
- **剖切** is an uncapped display cut, not a modeling operation. **测量** supports
  visible surface hits and reports m/cm/mm; these points are fixed in the world
  unlike bounds references. In short viewports the measurement panel temporarily
  replaces the other overlays. Surface picking collapses it to a strip; **停止取点**
  returns to the fields and Escape closes measurement and focuses **测量**.
  Neither tool changes the saved scene or exports.

## Compatibility and export

Loading an older document preserves its version. “启用完整建模” upgrades a copy
to v10 as an undoable edit; saving creates a new Canvas revision and preserves
the original in history. Newer documents require a client that declares their
`sceneContentVersions`. Unapplied multi-field edits block save, object switching
and closing until applied or reset. Each geometry operation retains upstream
topology, precision and cumulative work budgets; this is not an unrestricted
CAD kernel or physical simulation.

GLB includes geometry/materials and a mesh audit report that identifies uncertified
content. Binary STL requires closed certified solids, uses millimetres with Z up,
and rejects open/imported meshes or touching/intersecting separate bodies.
Native ZIP preserves the full source document, lights and views.

CSS is scoped under `.canvas-scene-editor` and uses container queries and
`@scope`. Provide a bounded nonzero height (editor minimum 320px, preview 160px).
Keyboard listeners stay under the root; board capture handlers must respect
`data-keyboard-owner="scene"`, `nodrag`, `nopan` and `nowheel`. Three resources
are released on replacement/disposal; asynchronous export holds geometry/texture
leases until it settles. A closed or changed scene cannot produce a stale download.

## Verification

Run the workspace `artifacts:prepare` first, then the package `typecheck`, `test`,
`verify:source`, and `test:browser` scripts. `build` emits the JavaScript, CSS and
declarations consumed by Canvas; the package entry imports its CSS automatically.
The browser suite uses pinned Playwright 1.61.1 and actual WebGL2; its in-memory
resource/CAS host is explicitly a test harness. It writes screenshots, actual
exports and a report under `output/scene-editor-browser`. Production persistence,
authorization and server/desktop integration are the Canvas host's responsibility.

See [SOURCE.md](./SOURCE.md) for provenance and distribution boundaries.

`renderSceneSnapshot(content, resolveResource, { width, height, viewId, signal })`
renders a disposable read-only viewport from fixed saved content without opening
an editor or draft. The default is 640×480 with the saved `default` view;
explicit integer dimensions may reach 2048×2048. Output uses pixel ratio 1,
the saved environment, the specified saved camera and no editor helpers. Unknown
views or invalid dimensions reject before rendering. Canvas uses this same API
for thumbnails and for Scene-derived Poster PNGs; source/revision authorization,
provenance and resource retention belong to the Canvas host.

`exportSceneContent(content, resolveResource, { format, width, height, viewId,
signal })` exposes the same disposable renderer for PNG or GLB, plus DOM-free
STL export. GLB/STL return a typed mesh audit `report`. It captures the
saved document and options before awaiting resource reads, verifies original
GLB bytes, and returns bytes/media type (plus PNG dimensions) without a download
side effect. PNG uses the saved camera and environment; GLB exports the native
geometry/materials. The viewport and its GPU context are released in `finally`,
including after cancellation or resource failure.

`SceneExportError.details` captures the failed phase (`initialize`, `load`,
`ready`, `camera`, or `encode`), format, dimensions, and viewport state before
cleanup. `contextLost` reports the observed WebGL loss state; it does not identify
why the browser lost its context. Aborted exports retain their original error.
The native runner preserves this bounded metadata under `native_render_failed`;
the durable export job exposes it as optional `failure.diagnostics`, including
after restart. Only recognized fields for the matching Scene export are stored:
no document content, stack traces, driver strings, or arbitrary renderer details.
Existing failure status and explicit retry behavior are unchanged.

The Product gate `pnpm --filter @societas/product test:native-lifecycle` exercises
twenty real compiled Scene editor open/draw/close cycles, checks that every GPU
context is lost on disposal, and verifies a 540px compact save/reopen/read-only
flow. It writes hosted-runner frame intervals and screenshots to
`output/native-lifecycle`; these timings are observations, not a dedicated-machine
performance budget. That fixture uses real IndexedDB drafts and an explicitly
in-memory mutation port; Desktop's separate Electron smoke verifies persistence.

An additional Firefox smoke can be requested by setting
`CANVAS_NATIVE_FIREFOX_SMOKE=1` for the same Product test. It runs the Chromium
lifecycle gate first, then loads each compiled editor in Firefox, edits and saves
through the host, and reopens the saved value. Its separate
`output/native-firefox/firefox-report.json` records actual WebGL2 availability,
renderer and draw calls; a missing or unlaunchable browser fails this explicit
check instead of being reported as compatible. On the current Windows runner,
Playwright Firefox exists but cannot launch because Windows reports an incorrect
side-by-side configuration. Firefox rendering and editing remain unverified there.

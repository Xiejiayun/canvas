# Scene integration in Canvas 1.4

Core and editor source: [Scene main at 20d8a24](https://github.com/Digital-Artifact-MoE/scene/commit/20d8a24eeac48a7d2f9a28627c393299b907ce29).
The core and editor source records retain exact upstream hashes. Canvas keeps its
own resource authorization, revision CAS, drafts, model providers and deployment.
The trusted product-stage geometry compiler retains the unchanged source at
`3557e637b4abb9aefa6cdfc5ba236bf473efe826` and adapts upstream
`packages/scene-operator/src/product-stage.ts` (SHA-256
`93e68c71fcb568d4205f76f99ccdddcd9545eeaefde0252f4847cd33b97a3491`) and
`product-support.ts` (`e3002af0a6b0d62d0a10f8f9c13663639335cf20e2d44c793b36c77e4adb49bd`).
Their pure geometry and support checks use Canvas resource staging; the UniDocs
operator runtime is not included.

## Modeling and editing

Scene supports versioned parameters, sketch/extrusion, revolve, linear sketch
constraints, bounded Boolean solids, reusable components, prismatic and revolute
assembly, interference analysis, and source-driven room/workstation layouts with
clearance zones. Precision transforms, measurement, alignment, arrays, snapping,
orthographic cameras, presentation lighting, physical surface presets and the
bundled living-room palettes are included.

“启用完整建模” upgrades a legacy document to v10 as an undoable draft edit.
Saving commits a new revision; existing saved versions remain unchanged and can
still be opened. Loading, importing or viewing a legacy document does not upgrade
it. Unsaved fields and unapplied editing forms must be completed or reset before
the editor closes or switches objects.

The feature set has the same conservative geometry/precision/work limits as the
pinned upstream. It is not a general CAD kernel, physics engine, or manufacturing
certification. Boolean ambiguity, unsupported topology and exhausted budgets
reject atomically, retaining the current document.

## Direct modeling and inspection

The original workflow exposed the sketch kernel mainly through source forms.
Creating a shape required entering expressions, the measurement panel offered
coordinates or bounding-box samples rather than surface hits, and saving a
camera invalidated the render geometry. The Canvas extension addresses these
at the input, display and resource-lifetime boundaries instead of replacing
the kernel or changing the persisted document format.

1. In a v3–v10 editor, choose **绘制实体**. Pick a workplane or click **贴合表面**
   and a visible triangle. A surface supplies the origin and normal, not a live
   constraint. Orthographic work views align to the corresponding axis plane
   before drawing; perspective lets you orbit without changing that plane.
2. Place the base center or use **两点定尺寸** for opposite corners or a center
   and radius. Rectangles, rounded plates, frames, circles, tubes and regular
   polygons accept exact dimensions. **自由轮廓** accepts 3–32 distinct vertices
   and closes the path automatically. Snap points on the local grid, set the
   height and direction, then check the translucent preview, area and volume.
3. **创建实体** applies the sketch and extrusion together, with one undo step.
   Use the inspector's tool selector for the selected extrusion's source sketch
   or its transform. The reverse direction offsets the base by the height at
   creation, not via a new constraint. Overlapping bodies do not automatically
   fuse or subtract. An unfinished drawing blocks save, export and close; Esc
   leaves point placement first, then cancels the drawing.
4. Inspect using **白模**, **线框** or **剖切**. The last option clips against a
   movable X/Y/Z plane across visible model bounds. It does not fill cut faces,
   change geometry or affect exports. **测量 → 表面两点测距** picks the visible
   mesh on the retained side, not an analytic curve. Points stay fixed in world
   space until cleared or closed. Use bounds samples to follow an edited object.

No new dependencies, database migration, document version or asset upload are
needed for these solids. Existing v1/v2 documents still need an explicit upgrade
for sketch creation. Viewport-only tools work without granting write access.

## Editing performance update

The upstream update reduces repeated work when refining a scene. Numeric
selection moves, alignment and arrays prepare operations for one atomic session
application. Public compile APIs and saved changes still perform full validation;
renderer preview data cannot authorize a commit. Assembly gestures reuse the
evaluation for their exact baseline and restore captured local poses on cancel.
Matching extrusions share mesh construction within one evaluation while each
instance still counts against the geometry budget.

The viewport retains Three objects, geometry and materials for bookmarks,
name, lock, visibility, eligible transforms and compatible appearance edits.
Geometry inputs, hierarchy, material identity sets and transforms affecting
derived geometry remain part of the rebuild key. Identical evaluated extrusion
meshes share a single geometry allocation per build, not across revisions with
different source geometry. Living-room palette imports reuse
the original archive with replacement scene JSON, avoiding recompression, and
saving avoids copying unchanged history snapshots.
Archive integrity, resource authorization, draft recovery and save CAS remain
enforced by the Canvas adapters.

These are editing responsiveness improvements, not a change to geometric
precision, tessellation or the supported v1–v10 formats. The upstream performance
report describes its own machine and component probes; its timing results are
not Canvas production measurements. Canvas regression checks cover retained
resources and unchanged edit/save/export behavior, with local CI evidence
recorded on the integration PR.

## Persistence, clients and export

The outer Canvas Scene artifact remains schema 1. Its nested content can use
Scene versions 1–10. Current Web, Desktop and SDK clients declare
`sceneContentVersions`; clients that omit it support only nested v1. The trusted
write boundary rejects an older client when a workspace contains newer Scene
content, including hidden revisions selected by pin, restore or Board history.
Private checkpoint writes also check the existing draft and both old/new base
revisions. Legacy callers without capability headers can still checkpoint v1
native drafts; advanced drafts require explicit nested-version support.
Canvas resource references and snapshot/draft envelopes stay distinct
from UniDocs storage. Portable Scene ZIP retains its v1 archive envelope and
preserves the nested document version and original GLB bytes.

PNG uses the saved camera and environment. GLB exports visual geometry/materials
with an audit report that distinguishes certified meshes from open or imported
geometry. Binary STL requires certified closed solids and uses millimetres with
Z up. It rejects open/imported meshes and touching or intersecting independent
bodies; an explicit Boolean result or separate export is required. Native ZIP
preserves editing sources, materials, lights, views and assets.

AI source edits share the domain validators and respect source dependencies and
selection scope. For v3 and later, `createProfileSolid` compiles the same native
sketch and extrusion as the editor. It counts as two operations, uses metres and
supports backward references by alias. It never stages model bytes or grants
permission to edit another subtree. Quality-object recipes are compiled and verified by trusted
code, then uploaded using the current actor's resource permissions. Only the
actual upload receipts can become document bindings; model-provided hashes,
URLs or arbitrary imported assets do not grant access. Checkpoints retain the
admitted bindings for resumable generation within the existing staging lifetime.

Desktop local model connections compile quality recipes in the main process.
A local Canvas session exists before inference; generated GLB bytes are staged
for that session and the SQLite save transaction revalidates the exact receipts
and bytes before retaining a revision. Receipts cannot be reused by another
session, and temporary receipt data is excluded from saved workspace snapshots.
Desktop account-backed generation currently supports native documents without
external media resources. Its account endpoint cannot yet transfer generated
resource bytes into local storage. A returned Scene or Poster containing such
resources is rejected with a clear message; use a local model connection for
quality assets or the web Canvas. Remote receipts never grant local access.

## Research, plan, build and verify

New physical Scenes can use a modeling plan before the first native edit.
Describe the intended use (illustration, replica or fit), public name and model,
dimensions with units, style and important connections. For example:

- `先查官网，按实物比例制作“IKEA LACK 304.499.08”边桌。桌板和四条桌腿需独立可编辑。`
- `不要联网，制作一个 40 × 20 × 10 mm 方块，公差 ±0.1 mm。`

The planner sees the request and pinned project references. Search is a separate
read-only operation, not an editor tool. When asked, approve only a public name
or model. No project context, drawings, full prompt or upload permissions go to
the search session. Without an interaction channel, only an explicit search
request with the exact public subject in quotes can search. Offline and original
design requests never search. Responses and Copilot can return tool-backed HTTPS
citations; Chat Completions can plan from supplied material but does not imply
search support. The progress panel shows sources, parts, assumptions and checks.
An observed citation is not a guarantee that a page is correct or official.
If critical specifications are missing or conflict, supply them when asked or
explicitly allow an illustration. A fit plan needs a tolerance and cannot rely
on assumptions. No search result is downloaded as a model or texture.

The original request still chooses the document version. Repeated parts share a
planned name and have distinct node identities. Plans with secondary details
build the structure first, then finish it in a second edit. Visible solids are
measured in metres (Y up) in the specified world, oriented part or shared frame;
the stage, lights and hidden operands are excluded. A single simple block uses
local X × Y × Z and a deterministic plan, with no additional inference or web
request. The default dimensional allowance is the smaller of 0.1% and 0.5 mm;
an explicit overall tolerance takes precedence. Contact and clearance checks
cover up to 16 selected solids in the current pose. Unresolved checks are not a
pass. A mismatch receives one focused geometry repair; continuing failure stops
automatic delivery. A later visual repair is measured again.

When the native renderer is configured, planned products also receive a temporary
side camera for silhouette and occlusion checks. The saved camera is unchanged.
Viewer limitations remain visible when rendering or image review is unavailable.
Private checkpoints bind evidence and the plan to the run, request, project
context, document version and model route. Resuming a matching run reuses a
completed search. Direct edits, variants and Poster requests retain their own
workflows. These checks do not provide photo reconstruction, motion/strength
analysis, fabrication approval or human acceptance.

## Validation and release

`pnpm test:e2e` includes the Scene editor's real WebGL browser gate and the
Product HTTP/PostgreSQL acceptance. These exercise real workplane clicks,
surface orientation, clipped two-point measurement, PNG isolation, compact
drawing, object filtering, view restoration, modeling interactions,
upgrade/undo, drafts, pending forms, export reports, nested-version capability
rejection, immutable exports, history and restart equality. Account/model test
fixtures are controlled; this does not establish a user's live OAuth or model
entitlement. Core and editor tests retain upstream numerical and budget checks
alongside Canvas boundary regressions.

Follow [local CI](LOCAL_CI.md) and [local release](LOCAL_RELEASE.md) for a clean,
committed source receipt, immutable image verification and production health
checks. New Scene documents cannot be read by the previous binary. Use
`manual-data-recovery`; switching back to the old image alone is not a data
recovery plan. Preserve a verified backup and account for writes after it.
Actual validation and deployment outcomes belong to the PR and release evidence.

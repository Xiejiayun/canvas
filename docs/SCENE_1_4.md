# Scene integration in Canvas 1.4

Source: [Scene main at 3557e637](https://github.com/Digital-Artifact-MoE/scene/commit/3557e637b4abb9aefa6cdfc5ba236bf473efe826).
The core and editor source records retain exact upstream hashes. Canvas keeps its
own resource authorization, revision CAS, drafts, model providers and deployment.
The trusted product-stage geometry compiler also adapts the pinned upstream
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
selection scope. Quality-object recipes are compiled and verified by trusted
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

## Validation and release

`pnpm test:e2e` includes the Scene editor's real WebGL browser gate and the
Product HTTP/PostgreSQL acceptance. These exercise modeling interactions,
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

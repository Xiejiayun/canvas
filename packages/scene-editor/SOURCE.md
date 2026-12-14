# Scene editor provenance

Source: [Digital-Artifact-MoE/scene](https://github.com/Digital-Artifact-MoE/scene), commit
`20d8a24eeac48a7d2f9a28627c393299b907ce29`. Extraction reads pinned Git objects;
the source checkout was clean and is not modified by the integration.

`provenance/source-manifest.json` records original and reviewed adapted SHA-256
hashes. `provenance/upstream` retains byte-exact original sources and fixtures.
The recorded sources include the complete modeling editor, hierarchy, comment
projection, session, CSS, Three viewport, bundled examples and upstream regressions.
`verify:source` verifies
both originals and adaptations without another checkout.

Adaptations replace UniDocs host/bootstrapping with Canvas resource ports,
Placement identity and string revision CAS. The session preserves core editing
operations, history, import verification, native archives and replay proof while
introducing explicit Canvas draft recovery. React/CSS/keyboard/resize lifecycle
belongs to the embedded container. Asynchronous viewport exports retain source
resources until completion. The canonical document/GLB/archive core is reused
from `@societas/scene-core`, not copied again. No source-repository runtime path,
UniDocs View host, Operator runtime or second version service is introduced.

Canvas accepts the versioned domain in one Scene resource type. Explicit v10
upgrade is an undoable draft edit, committed through normal revision CAS. The
UniDocs profile/type registration restriction is replaced by Canvas's nested
Scene version capability negotiation. Pending multi-field forms remain guarded
across blur and object selection. Existing draft recovery, save acknowledgement,
read-only and asynchronous import/export guards remain part of the adapter.

Canvas-local direct drawing, hover guides and workplanes use the core profile
compiler and the existing pending-form lifecycle. The inspector provides tool
navigation and an explicit positive-Y plane option. Viewport-only inspection,
section-aware picking and measurement share the rendered scene's object map;
temporary material overrides are restored synchronously. Bookmark changes do
not invalidate geometry, and repeated evaluated meshes share build-local GPU
resources. The compiled-editor browser gate covers these Canvas adaptations.

The performance update reuses compatible viewport resources and the solved assembly
pose during gestures, applies preview operations through the validated session, and
preserves immutable history snapshots when saving does not promote asset references.
Palette examples reuse one archive with independently validated scene JSON. The
browser gate includes real WebGL resource identity, stale asset builds, material
isolation, GLB export and assembly preview/cancel checks; these are correctness and
lifecycle assertions, not a timing or hardware GPU performance claim.
Canvas also invalidates the reuse key if a caller mutates a document during an
asynchronous asset build, so a later document cannot reuse mislabeled geometry.
The material-isolation browser regression selects mesh-bearing asset nodes from
their source metadata. Its fixture orders the non-mesh parent first, preventing
random imported identifiers from selecting a group instead of the intended mesh.

Canvas disposal also explicitly loses the viewport's WebGL context after releasing
renderer resources. The Product lifecycle regression measures twenty real editor
open/draw/close cycles and requires zero active contexts after each close, rather
than relying on browser garbage collection of detached canvases.

The pinned upstream repository declares no license. This is a private internal
extraction authorized by the workspace owner; no MIT or other redistribution
license is inferred. External distribution requires the appropriate ownership
and license clearance. Third-party dependencies retain their own licenses.

To record a reviewed change, run:

```powershell
node packages/scene-editor/scripts/finalize-provenance.mjs C:/workspace/scene --record-reviewed-adaptations
node packages/scene-editor/scripts/verify-source.mjs
```

The finalizer verifies pinned originals before recording adapted hashes and never
updates the original snapshots from dirty working-tree files.

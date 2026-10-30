# Scene editor provenance

Source: [Xiejiayun/scene](https://github.com/Xiejiayun/scene), commit
`a01b663a4083b8d2de67855de0c3e7cfb3182dc7`. Extraction reads only pinned Git
objects; the upstream working tree and later uncommitted prototype are excluded.

`provenance/source-manifest.json` records original and reviewed adapted SHA-256
hashes. `provenance/upstream` retains byte-exact original sources and fixtures.
Twelve sources/fixtures cover the real editor, hierarchy, comment projection,
session, CSS, Three viewport and upstream regressions. `verify:source` verifies
both originals and adaptations without another checkout.

Adaptations replace UniDocs host/bootstrapping with Canvas resource ports,
Placement identity and string revision CAS. The session preserves core editing
operations, history, import verification, native archives and replay proof while
introducing explicit Canvas draft recovery. React/CSS/keyboard/resize lifecycle
belongs to the embedded container. Asynchronous viewport exports retain source
resources until completion. The canonical document/GLB/archive core is reused
from `@societas/scene-core`, not copied again. No source-repository runtime path,
UniDocs View host, Operator runtime or second version service is introduced.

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

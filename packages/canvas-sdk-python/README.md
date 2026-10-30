# `societas-canvas-sdk`

Zero-dependency Python 3.11+ client for the authenticated Societas Canvas
`/api/v1` surface.

```python
import os
from uuid import uuid4

from societas_canvas import CanvasClient

canvas = CanvasClient(
    base_url=os.environ["CANVAS_BASE_URL"],
    token=os.environ["CANVAS_API_TOKEN"],
)

started = canvas.start_run(
    "project-1",
    "graph-1",
    {"idempotencyKey": str(uuid4())},
)
completed = canvas.wait_for_run(
    "project-1",
    started["snapshot"]["run"]["runId"],
)
```

The client keeps credentials in memory only, refuses redirects, verifies
`x-canvas-api-version: 1`, bounds JSON and download sizes, and maps server
failures to credential-free `CanvasApiError` values.

Available methods cover Project Webhooks and delivery history, Workflow Graphs,
scheduled or immediate Runs, schedule pause/resume and trigger history, Run
polling and events, Agent Tasks, candidate preview and atomic apply, Artifact
revision history, and binary or inline exports. See
[`examples/run_workflow.py`](./examples/run_workflow.py).

The resource workbench adds `list_resources`, `list_resource_revisions`,
`get_resource_revision`, `mutate_artifact`, `upload_artifact_resource`,
`read_artifact_resource`, `list_board_history`, and `mutate_board_history`.
These methods declare native document capabilities. Mutation JSON uses
the same camelCase wire fields as the TypeScript SDK: `mutationId`,
`clientTimestamp`, explicit `placementId` / `artifactId` / `revisionId` /
`elementRevision`, and head CAS for save/restore. Saves include exact resource
proofs; keep the same mutation id and body for retries. Historical edits fork.
Downloads require an explicit revision, private upload, or private draft context.
Unknown document JSON remains readable but cannot be written through mutations.
Fixed-revision native exports use `create_native_export(project_id, artifact_id,
revision_id, request)`, `get_native_export`, `cancel_native_export`,
`retry_native_export`, and `download_native_export`. The request uses camelCase
wire fields, for example `{"schemaVersion": 1, "idempotencyKey": "stable-key",
"format": "glb", "options": {}}`. Reuse the same body/key after response loss.
Poll the durable job until terminal; successful downloads return
`NativeExportDownload` with bytes, media type, filename and content hash, bounded
to 16 MiB and read through an authenticated same-origin path.

Poster formats are PNG/JPEG (pageId, scale 1 or 2), SVG, PDF (ordered pageIds,
screen settings) and `.poster`; Scene supports PNG (saved viewId, dimensions
64–2048), GLB and `.scene.zip`. Job receipts bind the source revision, resources,
options and output hashes. Create requires write scope; status/download require
current project membership. Legacy export methods retain their original formats.

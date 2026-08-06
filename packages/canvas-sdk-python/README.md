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

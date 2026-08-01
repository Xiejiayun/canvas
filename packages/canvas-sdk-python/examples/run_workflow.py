from __future__ import annotations

import json
import os
from uuid import uuid4

from societas_canvas import CanvasClient

canvas = CanvasClient(
    base_url=os.environ["CANVAS_BASE_URL"],
    token=os.environ["CANVAS_API_TOKEN"],
)
project_id = os.environ["CANVAS_PROJECT_ID"]
graph_id = os.environ["CANVAS_GRAPH_ID"]

started = canvas.start_run(
    project_id,
    graph_id,
    {"idempotencyKey": str(uuid4())},
)
snapshot = started["snapshot"]
completed = canvas.wait_for_run(project_id, snapshot["run"]["runId"])
print(json.dumps({"runId": completed["run"]["runId"], "status": completed["status"]}))

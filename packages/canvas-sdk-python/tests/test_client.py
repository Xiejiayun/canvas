from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "src"))

from societas_canvas import (  # noqa: E402
    BinaryArtifactExport,
    CanvasApiError,
    CanvasClient,
    CanvasProtocolError,
    InlineArtifactExport,
    TransportRequest,
    TransportResponse,
)

TOKEN = f"canvas_pat_{'a' * 43}"


def response(body: object, status: int = 200, headers: dict[str, str] | None = None) -> TransportResponse:
    return TransportResponse(
        status,
        {"content-type": "application/json", "x-canvas-api-version": "1", **(headers or {})},
        json.dumps(body).encode(),
    )


class CanvasClientTests(unittest.TestCase):
    def test_native_export_jobs_preserve_revision_and_authenticated_download(self) -> None:
        calls: list[TransportRequest] = []
        digest = f"sha256:{'a' * 64}"

        def transport(request: TransportRequest) -> TransportResponse:
            calls.append(request)
            if request.url.endswith("/download"):
                return TransportResponse(200, {"x-canvas-api-version": "1", "content-type": "model/gltf-binary", "content-disposition": 'attachment; filename="scene.glb"', "x-canvas-content-hash": digest}, b"glb")
            return response({"schemaVersion": 1, "exportId": "job-1", "status": "queued"})

        client = CanvasClient(base_url="https://canvas.example", token=TOKEN, transport=transport)
        request = {"schemaVersion": 1, "idempotencyKey": "stable-key", "format": "glb", "options": {}}
        client.create_native_export("project one", "artifact", "r1", request)
        client.create_native_export("project one", "artifact", "r1", request)
        client.get_native_export("project one", "job-1")
        client.cancel_native_export("project one", "job-1")
        client.retry_native_export("project one", "job-1")
        result = client.download_native_export("project one", "job-1")
        self.assertEqual((result.bytes, result.media_type, result.filename, result.content_hash), (b"glb", "model/gltf-binary", "scene.glb", digest))
        self.assertTrue(calls[0].url.endswith("/projects/project%20one/artifacts/artifact/revisions/r1/exports"))
        self.assertEqual(calls[0].body, calls[1].body)
        self.assertEqual(json.loads(calls[3].body), {"schemaVersion": 1})
        self.assertTrue(calls[4].url.endswith("/artifact-exports/job-1/retry"))
        self.assertEqual(calls[5].maximum_bytes, 16 * 1024 * 1024)
        for call in calls:
            self.assertEqual(call.headers["Authorization"], f"Bearer {TOKEN}")

    def test_native_resource_protocol_preserves_pins_proofs_and_legacy_capabilities(self) -> None:
        calls: list[TransportRequest] = []

        def transport(request: TransportRequest) -> TransportResponse:
            calls.append(request)
            if "/artifact-resources/" in request.url:
                return TransportResponse(200, {"x-canvas-api-version": "1", "content-type": "image/png"}, b"image")
            return response({"schemaVersion": 1, "items": []})

        client = CanvasClient(base_url="https://canvas.example", token=TOKEN, transport=transport)
        client.list_resources("project one", limit=2, cursor="opaque&cursor")
        client.list_resource_revisions("project one", "a")
        client.get_resource_revision("project one", "a", "r1")
        mutation = {"operation": "pin", "mutationId": "stable", "clientTimestamp": "2026-10-30T00:00:00.000Z", "target": {"placementId": "p", "artifactId": "a", "revisionId": "r1", "elementRevision": 7}, "revisionId": "r2"}
        client.mutate_artifact("project one", "board one", mutation)
        client.upload_artifact_resource("project one", {"schemaVersion": 1, "uploadId": "u"})
        self.assertEqual(client.read_artifact_resource("project one", f"sha256:{'a' * 64}", {"kind": "revision", "artifactId": "a", "revisionId": "r1"}), b"image")
        client.list_board_history("project one", "board one", before_sequence=5)
        client.mutate_board_history("project one", "board one", "undo", {"mutationId": "undo", "originalTransactionId": "t1", "expectedTransactionId": "t1"})
        client.list_graphs("project one")
        self.assertTrue(calls[0].url.endswith("artifact-library?limit=2&cursor=opaque%26cursor"))
        self.assertTrue(calls[3].url.endswith("artifact-mutations?boardId=board%20one"))
        self.assertEqual(json.loads(calls[3].body), mutation)
        self.assertTrue(calls[5].url.endswith("?artifactId=a&revisionId=r1"))
        for request in calls[:-1]:
            self.assertEqual(json.loads(request.headers["X-Canvas-Artifact-Capabilities"])["documentVersions"]["poster"], [1])
        self.assertNotIn("X-Canvas-Artifact-Capabilities", calls[-1].headers)
        with self.assertRaises(TypeError):
            client.list_resources("project", limit=101)
        with self.assertRaises(TypeError):
            client.read_artifact_resource("project", f"sha256:{'a' * 64}", {"kind": "revision", "artifactId": "a"})

    def test_validates_configuration_and_sends_closed_bearer_request(self) -> None:
        with self.assertRaisesRegex(TypeError, "HTTP or HTTPS"):
            CanvasClient(base_url="file:///tmp/canvas", token=TOKEN)
        with self.assertRaisesRegex(TypeError, "canonical"):
            CanvasClient(base_url="https://canvas.example", token="short")
        observed: list[TransportRequest] = []

        def transport(request: TransportRequest) -> TransportResponse:
            observed.append(request)
            return response({"schemaVersion": 1, "projectId": "project one", "boardId": "board-1", "graphs": []})

        client = CanvasClient(base_url="https://canvas.example/", token=TOKEN, transport=transport)
        self.assertEqual(client.list_graphs("project one")["graphs"], [])
        self.assertEqual(observed[0].url, "https://canvas.example/api/v1/projects/project%20one/graphs")
        self.assertEqual(observed[0].headers["Authorization"], f"Bearer {TOKEN}")
        self.assertEqual(observed[0].method, "GET")

    def test_maps_the_complete_versioned_route_family(self) -> None:
        calls: list[TransportRequest] = []

        def transport(request: TransportRequest) -> TransportResponse:
            calls.append(request)
            if "/webhooks" in request.url or request.url.endswith("/webhook-deliveries"):
                return response({"webhooks": [], "deliveries": []})
            if "/schedules" in request.url:
                return response({"schemaVersion": 1, "schedule": {}, "schedules": [], "triggers": []})
            if request.url.endswith("/exports/svg"):
                return response({"schemaVersion": 1, "format": "svg", "content": "<svg/>"})
            if "/artifacts/" in request.url and request.url.endswith("/revisions"):
                return response({"schemaVersion": 1, "artifact": {}, "revisions": []})
            if "/artifacts/" in request.url:
                return response({"schemaVersion": 1, "artifact": {}, "revision": {}})
            if request.url.endswith("/preview"):
                return response({"candidateSet": {}, "revisions": [], "preview": {}, "artifactDiffs": []})
            if request.url.endswith("/apply"):
                return response({"result": {"status": "applied", "transactionId": "transaction-1", "appliedRevisionIds": []}})
            if request.url.endswith("/candidate-sets"):
                return response({"candidateSets": []})
            if "/tasks/" in request.url and "/events" in request.url:
                return response({"events": [], "nextAfterSequence": None})
            if "/tasks" in request.url:
                return response({"taskAttempt": {}})
            if "/runs/" in request.url and "/events" in request.url:
                return response({"schemaVersion": 1, "events": []})
            if "/runs" in request.url:
                return response({"schemaVersion": 1, "snapshot": {"status": "succeeded"}})
            if request.url.endswith("/graphs") and request.method == "GET":
                return response({"schemaVersion": 1, "graphs": []})
            return response({"schemaVersion": 1, "graph": {}})

        client = CanvasClient(base_url="https://canvas.example", token=TOKEN, transport=transport)
        client.list_webhooks("project one")
        client.create_webhook(
            "project one",
            name="Run completion",
            endpoint_url="https://hooks.example/canvas",
            event_types=["workflow.run.succeeded.v1"],
            idempotency_key="webhook-create",
        )
        client.disable_webhook("project one", "webhook:one")
        client.list_webhook_deliveries("project one")
        client.list_webhook_deliveries("project one", "webhook:one")
        client.list_graphs("project one")
        client.get_graph("project one", "graph:one")
        client.create_graph("project one", {"blocks": [], "edges": [], "idempotencyKey": "create"})
        client.save_graph("project one", "graph:one", {"expectedVersion": 1, "blocks": [], "edges": [], "idempotencyKey": "save"})
        client.start_run("project one", "graph:one", {"idempotencyKey": "start"})
        client.list_schedules("project one", "graph:one")
        client.get_schedule("project one", "schedule:one")
        client.create_schedule("project one", "graph:one", {
            "name": "Daily",
            "cadence": {"kind": "daily", "timeOfDay": "09:00", "timeZone": "UTC"},
            "idempotencyKey": "schedule-create",
        })
        client.pause_schedule("project one", "schedule:one")
        client.resume_schedule("project one", "schedule:one")
        client.list_schedule_triggers("project one", "schedule:one")
        client.get_run("project one", "run:one")
        client.list_run_events("project one", "run:one", 2)
        client.cancel_run("project one", "run:one", "cancel")
        client.retry_run("project one", "run:one", "retry")
        client.create_task("board one", {"idempotencyKey": "create"})
        client.get_task("board one", "task:one")
        client.list_task_events("board one", "task:one", 3)
        client.list_candidate_sets("board one", "task:one")
        client.preview_candidate_set("board one", "candidate:one")
        client.apply_candidate_set("board one", "candidate:one", idempotency_key="apply", expected_base_board_sequence=4)
        client.list_artifact_revisions("project one", "artifact:one")
        client.get_artifact_revision("project one", "artifact:one", "revision:one")
        exported = client.get_artifact_export("project one", "artifact:one", "revision:one", "svg")

        self.assertIsInstance(exported, InlineArtifactExport)
        self.assertEqual(len(calls), 29)
        self.assertTrue(all(call.url.startswith("https://canvas.example/api/v1/") for call in calls))
        self.assertTrue(any("board%20one/tasks/task%3Aone/events?afterSequence=3" in call.url for call in calls))
        self.assertTrue(any("project%20one/webhooks/webhook%3Aone/deliveries" in call.url for call in calls))
        self.assertTrue(any("project%20one/schedules?graphId=graph%3Aone" in call.url for call in calls))
        self.assertTrue(any("project%20one/schedules/schedule%3Aone/triggers" in call.url for call in calls))
        with self.assertRaisesRegex(TypeError, "supported"):
            client.get_artifact_export("project one", "artifact:one", "revision:one", "../secret")  # type: ignore[arg-type]

    def test_maps_failures_rejects_protocol_drift_and_redacts_token(self) -> None:
        rejected = CanvasClient(
            base_url="https://canvas.example",
            token=TOKEN,
            transport=lambda _: response(
                {"error": {"code": "denied", "message": f"Do not echo {TOKEN}", "detail": {TOKEN: TOKEN}}},
                403,
            ),
        )
        with self.assertRaises(CanvasApiError) as raised:
            rejected.list_graphs("project-1")
        self.assertEqual(raised.exception.status_code, 403)
        self.assertEqual(raised.exception.code, "denied")
        self.assertNotIn(TOKEN, str(raised.exception))
        self.assertNotIn(TOKEN, str(raised.exception.detail))

        drifted = CanvasClient(
            base_url="https://canvas.example",
            token=TOKEN,
            transport=lambda _: TransportResponse(200, {"content-type": "application/json"}, b"{}"),
        )
        with self.assertRaises(CanvasProtocolError):
            drifted.list_graphs("project-1")

        redirected = CanvasClient(
            base_url="https://canvas.example",
            token=TOKEN,
            transport=lambda _: TransportResponse(302, {"location": "https://other.example"}, b""),
        )
        with self.assertRaisesRegex(CanvasProtocolError, "redirect"):
            redirected.list_graphs("project-1")

        oversized = CanvasClient(
            base_url="https://canvas.example",
            token=TOKEN,
            max_json_bytes=1024,
            transport=lambda _: response({}, headers={"content-length": "2048"}),
        )
        with self.assertRaisesRegex(CanvasProtocolError, "exceeds"):
            oversized.list_graphs("project-1")

        conflict = CanvasClient(
            base_url="https://canvas.example",
            token=TOKEN,
            transport=lambda _: response({"report": {"kind": "conflict", "currentBoardSequence": 5}}, 409),
        )
        self.assertEqual(
            conflict.apply_candidate_set(
                "board-1",
                "candidate-1",
                idempotency_key="apply",
                expected_base_board_sequence=4,
            ),
            {"report": {"kind": "conflict", "currentBoardSequence": 5}},
        )

    def test_waits_for_terminal_run_and_preserves_binary_metadata(self) -> None:
        reads = 0

        def transport(request: TransportRequest) -> TransportResponse:
            nonlocal reads
            if request.url.endswith("/exports/pdf"):
                return TransportResponse(
                    200,
                    {
                        "content-type": "application/pdf",
                        "content-disposition": 'attachment; filename="report.pdf"',
                        "x-canvas-api-version": "1",
                        "x-canvas-content-hash": f"sha256:{'b' * 64}",
                    },
                    bytes((1, 2, 3)),
                )
            reads += 1
            return response({"schemaVersion": 1, "snapshot": {"status": "running" if reads == 1 else "succeeded"}})

        client = CanvasClient(base_url="https://canvas.example", token=TOKEN, transport=transport)
        snapshot = client.wait_for_run("project-1", "run-1", poll_interval_seconds=0.05, timeout_seconds=2)
        self.assertEqual(snapshot["status"], "succeeded")
        self.assertEqual(reads, 2)
        exported = client.get_artifact_export("project-1", "artifact-1", "revision-1", "pdf")
        self.assertIsInstance(exported, BinaryArtifactExport)
        self.assertEqual(exported.bytes, bytes((1, 2, 3)))
        self.assertEqual(exported.filename, "report.pdf")
        self.assertEqual(exported.content_hash, f"sha256:{'b' * 64}")

    def test_manages_canvases_boards_and_delete_requests_matching_ts_sdk(self) -> None:
        calls: list[TransportRequest] = []

        def transport(request: TransportRequest) -> TransportResponse:
            calls.append(request)
            if request.method == "DELETE":
                return response({"deleted": True, "canvasId": "canvas one"})
            if request.url.endswith("/canvases") and request.method == "GET":
                return response({"canvases": [{"canvasId": "canvas one", "title": "Main", "intent": "Explore"}]})
            if request.url.endswith("/canvases") and request.method == "POST":
                return response({"canvas": {"canvasId": "canvas one", "title": "Main", "intent": "Explore"}, "replayed": False})
            if "/canvas-board?" in request.url:
                return response({"boardId": "canvas one", "board": {"id": "canvas one", "boardRevision": 3, "elements": {}}})
            if "/canvas-organization?" in request.url:
                return response({"boardId": "canvas one", "board": {"id": "canvas one", "boardRevision": 4}, "replayed": False})
            raise AssertionError(f"Unexpected request: {request.method} {request.url}")

        client = CanvasClient(base_url="https://canvas.example", token=TOKEN, transport=transport)
        listed = client.list_canvases("project one")
        self.assertEqual(listed["canvases"][0]["canvasId"], "canvas one")

        created_dict = client.create_canvas("project one", {"canvasId": "canvas one", "title": "Main", "intent": "Explore"})
        self.assertEqual(created_dict["replayed"], False)

        created_kw = client.create_canvas("project one", canvas_id="canvas one", title="Main", intent="Explore")
        self.assertEqual(created_kw["replayed"], False)

        board = client.get_canvas("project one", "canvas one")
        self.assertEqual(board["boardId"], "canvas one")

        organization = {
            "action": "create_frame",
            "idempotencyKey": "org-1",
            "clientTimestamp": "2026-12-16T00:00:00.000Z",
            "expectedBoardRevision": 3,
            "name": "Flow",
            "frame": {"x": 10, "y": 20, "width": 800, "height": 600},
            "children": [{"elementId": "el-1", "x": 30, "y": 40}],
        }
        organized = client.organize_canvas("project one", "canvas one", organization)
        self.assertEqual(organized["board"]["boardRevision"], 4)

        deleted = client.delete_canvas("project one", "canvas one")
        self.assertEqual(deleted, {"deleted": True, "canvasId": "canvas one"})

        self.assertEqual(len(calls), 6)
        self.assertEqual((calls[0].method, calls[0].url), ("GET", "https://canvas.example/api/v1/projects/project%20one/canvases"))
        self.assertNotIn("X-Canvas-Artifact-Capabilities", calls[0].headers)
        self.assertIsNone(calls[0].body)

        self.assertEqual((calls[1].method, calls[1].url), ("POST", "https://canvas.example/api/v1/projects/project%20one/canvases"))
        self.assertEqual(json.loads(calls[1].body or b""), {"canvasId": "canvas one", "title": "Main", "intent": "Explore"})
        self.assertEqual(calls[1].body, calls[2].body)
        self.assertNotIn("X-Canvas-Artifact-Capabilities", calls[1].headers)

        self.assertEqual((calls[3].method, calls[3].url), ("GET", "https://canvas.example/api/v1/projects/project%20one/canvas-board?boardId=canvas%20one"))
        self.assertIn("X-Canvas-Artifact-Capabilities", calls[3].headers)

        self.assertEqual((calls[4].method, calls[4].url), ("POST", "https://canvas.example/api/v1/projects/project%20one/canvas-organization?boardId=canvas%20one"))
        self.assertEqual(json.loads(calls[4].body or b""), organization)
        self.assertIn("X-Canvas-Artifact-Capabilities", calls[4].headers)

        self.assertEqual((calls[5].method, calls[5].url), ("DELETE", "https://canvas.example/api/v1/projects/project%20one/canvases/canvas%20one"))
        self.assertIsNone(calls[5].body)
        self.assertNotIn("Content-Type", calls[5].headers)
        self.assertNotIn("X-Canvas-Artifact-Capabilities", calls[5].headers)

        with self.assertRaises(TypeError):
            client.create_canvas("project one", {"canvasId": "c1", "title": "Main", "intent": ""}, canvas_id="c1")
        with self.assertRaises(TypeError):
            client.delete_canvas("project one", "bad/segment")


if __name__ == "__main__":
    unittest.main()

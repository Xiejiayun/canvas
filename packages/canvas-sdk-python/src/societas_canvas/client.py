from __future__ import annotations

import json
import re
import socket
import time
from collections.abc import Callable
from email.message import Message
from http.client import HTTPResponse
from typing import Any, Literal
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urlsplit, urlunsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from .types import (
    ArtifactExport,
    ArtifactExportFormat,
    BinaryArtifactExport,
    CanvasListResponse,
    CanvasOrganizationInput,
    CreateCanvasInput,
    HttpMethod,
    InlineArtifactExport,
    NativeExportDownload,
    JsonObject,
    JsonValue,
    TransportRequest,
    TransportResponse,
)

Transport = Callable[[TransportRequest], TransportResponse]

_TOKEN_PATTERN = re.compile(r"^canvas_pat_[A-Za-z0-9_-]{43}$")
_TERMINAL_RUN_STATUSES = frozenset(("succeeded", "failed", "cancelled"))
_EXPORT_FORMATS = frozenset(("svg", "png", "html", "zip", "pdf", "pptx", "docx", "xlsx"))
_ARTIFACT_CAPABILITIES = json.dumps({"protocolVersion": 1, "documentVersions": {kind: [1] for kind in ("ui", "html", "diagram", "blank", "poster", "scene")}, "sceneContentVersions": list(range(1, 11))}, separators=(",", ":"))
_FILENAME_PATTERN = re.compile(r'(?:^|;)\s*filename=(?:"([^"]+)"|([^;]+))', re.IGNORECASE)


class CanvasSdkError(Exception):
    """Base error for safe, credential-free SDK failures."""


class CanvasApiError(CanvasSdkError):
    def __init__(self, status_code: int, code: str, message: str, detail: JsonObject | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.detail = detail


class CanvasProtocolError(CanvasSdkError):
    pass


class CanvasTransportError(CanvasSdkError):
    pass


class CanvasWaitTimeoutError(CanvasSdkError):
    def __init__(self, run_id: str, timeout_seconds: float) -> None:
        super().__init__(f"Canvas Run {run_id} did not finish within {timeout_seconds:g} seconds.")
        self.run_id = run_id
        self.timeout_seconds = timeout_seconds


class _NoRedirects(HTTPRedirectHandler):
    def redirect_request(
        self,
        req: Request,
        fp: Any,
        code: int,
        msg: str,
        headers: Message,
        newurl: str,
    ) -> None:
        return None


_OPENER = build_opener(_NoRedirects())


def _bounded_integer(value: int | None, fallback: int, name: str, minimum: int, maximum: int) -> int:
    result = fallback if value is None else value
    if isinstance(result, bool) or not isinstance(result, int) or result < minimum or result > maximum:
        raise TypeError(f"{name} must be an integer from {minimum} through {maximum}.")
    return result


def _bounded_number(value: float | None, fallback: float, name: str, minimum: float, maximum: float) -> float:
    result = fallback if value is None else value
    if isinstance(result, bool) or not isinstance(result, (int, float)) or not minimum <= float(result) <= maximum:
        raise TypeError(f"{name} must be a number from {minimum:g} through {maximum:g}.")
    return float(result)


def _normalized_base_url(raw: str) -> str:
    if not isinstance(raw, str):
        raise TypeError("base_url must be an absolute HTTP or HTTPS URL.")
    try:
        parsed = urlsplit(raw)
        hostname = parsed.hostname
        port = parsed.port
    except ValueError as error:
        raise TypeError("base_url must be an absolute HTTP or HTTPS URL.") from error
    if (
        parsed.scheme not in ("http", "https")
        or hostname is None
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
    ):
        raise TypeError("base_url must be an absolute HTTP or HTTPS URL without credentials, query, or fragment.")
    netloc = hostname if port is None else f"{hostname}:{port}"
    if ":" in hostname and not hostname.startswith("["):
        netloc = f"[{hostname}]" if port is None else f"[{hostname}]:{port}"
    return urlunsplit((parsed.scheme, netloc, parsed.path.rstrip("/"), "", ""))


def _segment(value: str, name: str) -> str:
    if not isinstance(value, str) or not value or len(value) > 240 or "/" in value:
        raise TypeError(f"{name} must be a bounded non-empty path segment.")
    return quote(value, safe="")


def _export_format(value: ArtifactExportFormat) -> ArtifactExportFormat:
    if value not in _EXPORT_FORMATS:
        raise TypeError("format must be a supported Canvas artifact export format.")
    return value


def _header_map(headers: Message | dict[str, str]) -> dict[str, str]:
    return {key.lower(): value for key, value in headers.items()}


def _declared_size(headers: dict[str, str], maximum_bytes: int) -> None:
    declared = headers.get("content-length")
    if declared is not None and (not declared.isdigit() or int(declared) > maximum_bytes):
        raise CanvasProtocolError(f"Canvas API response exceeds the {maximum_bytes}-byte limit.")


def _read_bounded(response: HTTPResponse | HTTPError, headers: dict[str, str], maximum_bytes: int) -> bytes:
    _declared_size(headers, maximum_bytes)
    body = response.read(maximum_bytes + 1)
    if len(body) > maximum_bytes:
        raise CanvasProtocolError(f"Canvas API response exceeds the {maximum_bytes}-byte limit.")
    return body


def _default_transport(request: TransportRequest) -> TransportResponse:
    http_request = Request(
        request.url,
        data=request.body,
        headers=request.headers,
        method=request.method,
    )
    try:
        response = _OPENER.open(http_request, timeout=request.timeout_seconds)
    except HTTPError as error:
        try:
            headers = _header_map(error.headers)
            body = _read_bounded(error, headers, request.maximum_bytes)
            return TransportResponse(error.code, headers, body)
        finally:
            error.close()
    except (URLError, TimeoutError, socket.timeout, OSError):
        raise CanvasTransportError("Canvas API request failed before a response was received.") from None
    with response:
        headers = _header_map(response.headers)
        body = _read_bounded(response, headers, request.maximum_bytes)
        return TransportResponse(response.status, headers, body)


def _json_object(body: bytes) -> JsonObject:
    try:
        value = json.loads(body.decode("utf-8", errors="strict"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise CanvasProtocolError("Canvas API returned invalid UTF-8 JSON.") from None
    if not isinstance(value, dict):
        raise CanvasProtocolError("Canvas API response must be a JSON object.")
    return value


def _redact(value: JsonValue, token: str) -> JsonValue:
    if isinstance(value, str):
        return value.replace(token, "[REDACTED]")
    if isinstance(value, list):
        return [_redact(item, token) for item in value]
    if isinstance(value, dict):
        return {key.replace(token, "[REDACTED]"): _redact(item, token) for key, item in value.items()}
    return value


def _filename(value: str | None) -> str | None:
    if value is None:
        return None
    match = _FILENAME_PATTERN.search(value)
    filename = ((match.group(1) or match.group(2)).strip() if match else "")
    if not filename or len(filename) > 240 or "/" in filename or "\\" in filename:
        return None
    return filename


class CanvasClient:
    def __init__(
        self,
        *,
        base_url: str,
        token: str,
        timeout_seconds: float = 30,
        max_json_bytes: int = 8 * 1024 * 1024,
        max_download_bytes: int = 128 * 1024 * 1024,
        transport: Transport | None = None,
    ) -> None:
        self._base_url = _normalized_base_url(base_url)
        if not isinstance(token, str) or _TOKEN_PATTERN.fullmatch(token) is None:
            raise TypeError("token must be a canonical Canvas Project API token.")
        self._token = token
        self._timeout_seconds = _bounded_number(timeout_seconds, 30, "timeout_seconds", 0.001, 300)
        self._max_json_bytes = _bounded_integer(max_json_bytes, 8 * 1024 * 1024, "max_json_bytes", 1024, 64 * 1024 * 1024)
        self._max_download_bytes = _bounded_integer(max_download_bytes, 128 * 1024 * 1024, "max_download_bytes", 1024, 512 * 1024 * 1024)
        self._transport = _default_transport if transport is None else transport

    def _request(
        self,
        method: HttpMethod,
        path: str,
        body: JsonObject | None,
        maximum_bytes: int,
        accepted_status_codes: frozenset[int] = frozenset(),
        artifact_protocol: bool = False,
    ) -> TransportResponse:
        encoded_body: bytes | None = None
        if body is not None:
            try:
                encoded_body = json.dumps(body, allow_nan=False, separators=(",", ":")).encode("utf-8")
            except (TypeError, ValueError):
                raise TypeError("request body must contain only JSON values.") from None
        request = TransportRequest(
            method=method,
            url=f"{self._base_url}{path}",
            headers={
                "Accept": "application/json, application/octet-stream;q=0.9, */*;q=0.8",
                "Authorization": f"Bearer {self._token}",
                **({"X-Canvas-Artifact-Capabilities": _ARTIFACT_CAPABILITIES} if artifact_protocol else {}),
                **({"Content-Type": "application/json"} if body is not None else {}),
            },
            body=encoded_body,
            timeout_seconds=self._timeout_seconds,
            maximum_bytes=maximum_bytes,
        )
        try:
            response = self._transport(request)
        except CanvasSdkError:
            raise
        except Exception:
            raise CanvasTransportError("Canvas API request failed before a response was received.") from None
        if 300 <= response.status_code < 400:
            raise CanvasProtocolError("Canvas API redirects are not allowed.")
        headers = _header_map(response.headers)
        _declared_size(headers, maximum_bytes)
        if len(response.body) > maximum_bytes:
            raise CanvasProtocolError(f"Canvas API response exceeds the {maximum_bytes}-byte limit.")
        if headers.get("x-canvas-api-version") != "1":
            raise CanvasProtocolError("Canvas API response did not declare version 1.")
        normalized = TransportResponse(response.status_code, headers, response.body)
        if not 200 <= response.status_code < 300 and response.status_code not in accepted_status_codes:
            self._raise_api_error(normalized)
        return normalized

    def _raise_api_error(self, response: TransportResponse) -> None:
        code = "http_error"
        message = f"Canvas API request failed with HTTP {response.status_code}."
        detail: JsonObject | None = None
        try:
            body = _json_object(response.body)
            candidate = body.get("rejection", body.get("error"))
            if isinstance(candidate, dict) and isinstance(candidate.get("code"), str) and isinstance(candidate.get("message"), str):
                code = candidate["code"].replace(self._token, "[REDACTED]")
                message = candidate["message"].replace(self._token, "[REDACTED]")
                raw_detail = candidate.get("detail")
                if isinstance(raw_detail, dict):
                    redacted_detail = _redact(raw_detail, self._token)
                    if isinstance(redacted_detail, dict):
                        detail = redacted_detail
        except CanvasProtocolError:
            pass
        raise CanvasApiError(response.status_code, code, message, detail)

    def _json(
        self,
        method: HttpMethod,
        path: str,
        body: JsonObject | None = None,
        accepted_status_codes: frozenset[int] = frozenset(),
        artifact_protocol: bool = False,
    ) -> JsonObject:
        response = self._request(method, path, body, self._max_json_bytes, accepted_status_codes, artifact_protocol)
        media_type = response.headers.get("content-type", "").split(";", 1)[0].strip().lower()
        if media_type != "application/json":
            raise CanvasProtocolError("Canvas API JSON route returned an unsupported media type.")
        return _json_object(response.body)

    @staticmethod
    def _library_query(limit: int | None, cursor: str | None) -> str:
        query: dict[str, str] = {}
        if limit is not None:
            query["limit"] = str(_bounded_integer(limit, 30, "limit", 1, 100))
        if cursor is not None:
            if not isinstance(cursor, str) or not cursor or len(cursor) > 4096:
                raise TypeError("Invalid library cursor.")
            query["cursor"] = cursor
        return f"?{urlencode(query)}" if query else ""

    def list_canvases(self, project_id: str) -> CanvasListResponse | JsonObject:
        return self._json("GET", f"/api/v1/projects/{_segment(project_id, 'project_id')}/canvases")

    def create_canvas(
        self,
        project_id: str,
        input: CreateCanvasInput | JsonObject | None = None,
        *,
        canvas_id: str | None = None,
        title: str | None = None,
        intent: str | None = None,
    ) -> JsonObject:
        if input is not None and any(value is not None for value in (canvas_id, title, intent)):
            raise TypeError("Pass either an input mapping or keyword canvas_id/title/intent, not both.")
        if input is not None:
            if not isinstance(input, dict):
                raise TypeError("input must be a mapping with canvasId, title, and intent.")
            payload: JsonObject = dict(input)
        else:
            if not isinstance(canvas_id, str) or not canvas_id:
                raise TypeError("canvas_id must be a non-empty string.")
            if not isinstance(title, str) or not title:
                raise TypeError("title must be a non-empty string.")
            if intent is not None and not isinstance(intent, str):
                raise TypeError("intent must be a string.")
            payload = {"canvasId": canvas_id, "title": title, "intent": "" if intent is None else intent}
        return self._json("POST", f"/api/v1/projects/{_segment(project_id, 'project_id')}/canvases", payload)

    def delete_canvas(self, project_id: str, canvas_id: str) -> JsonObject:
        return self._json(
            "DELETE",
            f"/api/v1/projects/{_segment(project_id, 'project_id')}/canvases/{_segment(canvas_id, 'canvas_id')}",
        )

    def get_canvas(self, project_id: str, board_id: str) -> JsonObject:
        return self._json(
            "GET",
            f"/api/v1/projects/{_segment(project_id, 'project_id')}/canvas-board?boardId={_segment(board_id, 'board_id')}",
            artifact_protocol=True,
        )

    def organize_canvas(
        self,
        project_id: str,
        board_id: str,
        input: CanvasOrganizationInput | JsonObject,
    ) -> JsonObject:
        if not isinstance(input, dict):
            raise TypeError("input must be a JSON object.")
        return self._json(
            "POST",
            f"/api/v1/projects/{_segment(project_id, 'project_id')}/canvas-organization?boardId={_segment(board_id, 'board_id')}",
            dict(input),
            artifact_protocol=True,
        )

    def list_resources(self, project_id: str, *, limit: int | None = None, cursor: str | None = None) -> JsonObject:
        return self._json("GET", f"/api/v1/projects/{_segment(project_id, 'project_id')}/artifact-library{self._library_query(limit, cursor)}", artifact_protocol=True)

    def list_resource_revisions(self, project_id: str, artifact_id: str, *, limit: int | None = None, cursor: str | None = None) -> JsonObject:
        return self._json("GET", f"/api/v1/projects/{_segment(project_id, 'project_id')}/artifact-library/{_segment(artifact_id, 'artifact_id')}/revisions{self._library_query(limit, cursor)}", artifact_protocol=True)

    def get_resource_revision(self, project_id: str, artifact_id: str, revision_id: str) -> JsonObject:
        return self._json("GET", f"/api/v1/projects/{_segment(project_id, 'project_id')}/artifact-library/{_segment(artifact_id, 'artifact_id')}/revisions/{_segment(revision_id, 'revision_id')}", artifact_protocol=True)

    def mutate_artifact(self, project_id: str, board_id: str, mutation: JsonObject) -> JsonObject:
        """Commit an explicit placement mutation. Preserve mutationId when retrying."""
        return self._json("POST", f"/api/v1/projects/{_segment(project_id, 'project_id')}/artifact-mutations?boardId={_segment(board_id, 'board_id')}", mutation, artifact_protocol=True)

    def upload_artifact_resource(self, project_id: str, upload: JsonObject) -> JsonObject:
        return self._json("POST", f"/api/v1/projects/{_segment(project_id, 'project_id')}/artifact-resource-uploads", upload, artifact_protocol=True)

    def read_artifact_resource(self, project_id: str, resource_hash: str, source: JsonObject) -> bytes:
        if not isinstance(resource_hash, str) or re.fullmatch(r"sha256:[a-f0-9]{64}", resource_hash) is None:
            raise TypeError("A SHA-256 resource identity is required.")
        keys = {"upload": ("uploadId",), "revision": ("artifactId", "revisionId"), "draft": ("draftId",)}.get(source.get("kind"))
        if keys is None or set(source) != {"kind", *keys}:
            raise TypeError("Unknown resource context.")
        query: dict[str, str] = {}
        for key in keys:
            value = source[key]
            if not isinstance(value, str) or not value.strip() or len(value) > 240:
                raise TypeError("Invalid resource context identity.")
            query[key] = value
        return self._request("GET", f"/api/v1/projects/{_segment(project_id, 'project_id')}/artifact-resources/{quote(resource_hash, safe='')}?{urlencode(query)}", None, min(self._max_download_bytes, 8 * 1024 * 1024), artifact_protocol=True).body

    def create_native_export(self, project_id: str, artifact_id: str, revision_id: str, request: JsonObject) -> JsonObject:
        """Export this saved revision. Reuse idempotencyKey across response-loss retries."""
        return self._json("POST", f"/api/v1/projects/{_segment(project_id, 'project_id')}/artifacts/{_segment(artifact_id, 'artifact_id')}/revisions/{_segment(revision_id, 'revision_id')}/exports", request, artifact_protocol=True)

    def get_native_export(self, project_id: str, export_id: str) -> JsonObject:
        return self._json("GET", f"/api/v1/projects/{_segment(project_id, 'project_id')}/artifact-exports/{_segment(export_id, 'export_id')}", artifact_protocol=True)

    def cancel_native_export(self, project_id: str, export_id: str) -> JsonObject:
        return self._json("POST", f"/api/v1/projects/{_segment(project_id, 'project_id')}/artifact-exports/{_segment(export_id, 'export_id')}/cancel", {"schemaVersion": 1}, artifact_protocol=True)

    def retry_native_export(self, project_id: str, export_id: str) -> JsonObject:
        return self._json("POST", f"/api/v1/projects/{_segment(project_id, 'project_id')}/artifact-exports/{_segment(export_id, 'export_id')}/retry", {"schemaVersion": 1}, artifact_protocol=True)

    def download_native_export(self, project_id: str, export_id: str) -> NativeExportDownload:
        # Reconstruct a same-origin path. Never follow a server-supplied download URL with a PAT.
        result = self._request("GET", f"/api/v1/projects/{_segment(project_id, 'project_id')}/artifact-exports/{_segment(export_id, 'export_id')}/download", None, min(self._max_download_bytes, 16 * 1024 * 1024), artifact_protocol=True)
        return NativeExportDownload(result.body, result.headers.get("content-type", "application/octet-stream").split(";", 1)[0].strip(), _filename(result.headers.get("content-disposition")), result.headers.get("x-canvas-content-hash"))

    def list_board_history(self, project_id: str, board_id: str, *, before_sequence: int | None = None) -> JsonObject:
        cursor = "" if before_sequence is None else f"&beforeSequence={_bounded_integer(before_sequence, 1, 'before_sequence', 1, 2**53 - 1)}"
        return self._json("GET", f"/api/v1/projects/{_segment(project_id, 'project_id')}/board-history?boardId={_segment(board_id, 'board_id')}{cursor}", artifact_protocol=True)

    def mutate_board_history(self, project_id: str, board_id: str, action: Literal["undo", "redo"], mutation: JsonObject) -> JsonObject:
        if action not in ("undo", "redo"):
            raise TypeError("History action must be undo or redo.")
        return self._json("POST", f"/api/v1/projects/{_segment(project_id, 'project_id')}/board-history/{action}?boardId={_segment(board_id, 'board_id')}", mutation, artifact_protocol=True)

    def list_webhooks(self, project_id: str) -> JsonObject:
        return self._json("GET", f"/api/v1/projects/{_segment(project_id, 'project_id')}/webhooks")

    def create_webhook(
        self,
        project_id: str,
        *,
        name: str,
        endpoint_url: str,
        event_types: list[str],
        idempotency_key: str,
    ) -> JsonObject:
        return self._json(
            "POST",
            f"/api/v1/projects/{_segment(project_id, 'project_id')}/webhooks",
            {"name": name, "endpointUrl": endpoint_url, "eventTypes": event_types, "idempotencyKey": idempotency_key},
        )

    def disable_webhook(self, project_id: str, subscription_id: str) -> JsonObject:
        return self._json(
            "POST",
            f"/api/v1/projects/{_segment(project_id, 'project_id')}/webhooks/{_segment(subscription_id, 'subscription_id')}/disable",
            {"expectedStatus": "active"},
        )

    def list_webhook_deliveries(self, project_id: str, subscription_id: str | None = None) -> JsonObject:
        project = _segment(project_id, "project_id")
        path = (
            f"/api/v1/projects/{project}/webhook-deliveries"
            if subscription_id is None
            else f"/api/v1/projects/{project}/webhooks/{_segment(subscription_id, 'subscription_id')}/deliveries"
        )
        return self._json("GET", path)

    def list_graphs(self, project_id: str) -> JsonObject:
        return self._json("GET", f"/api/v1/projects/{_segment(project_id, 'project_id')}/graphs")

    def get_graph(self, project_id: str, graph_id: str) -> JsonObject:
        return self._json("GET", f"/api/v1/projects/{_segment(project_id, 'project_id')}/graphs/{_segment(graph_id, 'graph_id')}")

    def create_graph(self, project_id: str, input: JsonObject) -> JsonObject:
        return self._json("POST", f"/api/v1/projects/{_segment(project_id, 'project_id')}/graphs", input)

    def save_graph(self, project_id: str, graph_id: str, input: JsonObject) -> JsonObject:
        return self._json("POST", f"/api/v1/projects/{_segment(project_id, 'project_id')}/graphs/{_segment(graph_id, 'graph_id')}/save", input)

    def start_run(self, project_id: str, graph_id: str, input: JsonObject) -> JsonObject:
        return self._json("POST", f"/api/v1/projects/{_segment(project_id, 'project_id')}/graphs/{_segment(graph_id, 'graph_id')}/runs", input)

    def list_schedules(self, project_id: str, graph_id: str | None = None) -> JsonObject:
        query = "" if graph_id is None else f"?graphId={_segment(graph_id, 'graph_id')}"
        return self._json("GET", f"/api/v1/projects/{_segment(project_id, 'project_id')}/schedules{query}")

    def get_schedule(self, project_id: str, schedule_id: str) -> JsonObject:
        return self._json("GET", f"/api/v1/projects/{_segment(project_id, 'project_id')}/schedules/{_segment(schedule_id, 'schedule_id')}")

    def create_schedule(self, project_id: str, graph_id: str, input: JsonObject) -> JsonObject:
        return self._json("POST", f"/api/v1/projects/{_segment(project_id, 'project_id')}/graphs/{_segment(graph_id, 'graph_id')}/schedules", input)

    def pause_schedule(self, project_id: str, schedule_id: str) -> JsonObject:
        return self._json("POST", f"/api/v1/projects/{_segment(project_id, 'project_id')}/schedules/{_segment(schedule_id, 'schedule_id')}/pause", {})

    def resume_schedule(self, project_id: str, schedule_id: str) -> JsonObject:
        return self._json("POST", f"/api/v1/projects/{_segment(project_id, 'project_id')}/schedules/{_segment(schedule_id, 'schedule_id')}/resume", {})

    def list_schedule_triggers(self, project_id: str, schedule_id: str) -> JsonObject:
        return self._json("GET", f"/api/v1/projects/{_segment(project_id, 'project_id')}/schedules/{_segment(schedule_id, 'schedule_id')}/triggers")

    def get_run(self, project_id: str, run_id: str) -> JsonObject:
        return self._json("GET", f"/api/v1/projects/{_segment(project_id, 'project_id')}/runs/{_segment(run_id, 'run_id')}")

    def list_run_events(self, project_id: str, run_id: str, after_sequence: int | None = None) -> JsonObject:
        cursor = "" if after_sequence is None else f"?afterSequence={_bounded_integer(after_sequence, 0, 'after_sequence', 0, 2**53 - 1)}"
        return self._json("GET", f"/api/v1/projects/{_segment(project_id, 'project_id')}/runs/{_segment(run_id, 'run_id')}/events{cursor}")

    def cancel_run(self, project_id: str, run_id: str, idempotency_key: str) -> JsonObject:
        return self._json("POST", f"/api/v1/projects/{_segment(project_id, 'project_id')}/runs/{_segment(run_id, 'run_id')}/cancel", {"idempotencyKey": idempotency_key})

    def retry_run(self, project_id: str, run_id: str, idempotency_key: str) -> JsonObject:
        return self._json("POST", f"/api/v1/projects/{_segment(project_id, 'project_id')}/runs/{_segment(run_id, 'run_id')}/retry", {"idempotencyKey": idempotency_key})

    def wait_for_run(
        self,
        project_id: str,
        run_id: str,
        *,
        poll_interval_seconds: float = 1,
        timeout_seconds: float = 300,
    ) -> JsonObject:
        poll_interval = _bounded_number(poll_interval_seconds, 1, "poll_interval_seconds", 0.05, 60)
        timeout = _bounded_number(timeout_seconds, 300, "timeout_seconds", 0.001, 24 * 60 * 60)
        deadline = time.monotonic() + timeout
        while True:
            response = self.get_run(project_id, run_id)
            snapshot = response.get("snapshot")
            if not isinstance(snapshot, dict) or not isinstance(snapshot.get("status"), str):
                raise CanvasProtocolError("Canvas Run response did not contain a valid snapshot.")
            if snapshot["status"] in _TERMINAL_RUN_STATUSES:
                return snapshot
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise CanvasWaitTimeoutError(run_id, timeout)
            time.sleep(min(poll_interval, remaining))

    def create_task(self, board_id: str, input: JsonObject) -> JsonObject:
        return self._json("POST", f"/api/v1/boards/{_segment(board_id, 'board_id')}/tasks", input)

    def get_task(self, board_id: str, task_id: str) -> JsonObject:
        return self._json("GET", f"/api/v1/boards/{_segment(board_id, 'board_id')}/tasks/{_segment(task_id, 'task_id')}")

    def list_task_events(self, board_id: str, task_id: str, after_sequence: int | None = None) -> JsonObject:
        cursor = "" if after_sequence is None else f"?afterSequence={_bounded_integer(after_sequence, 0, 'after_sequence', 0, 2**53 - 1)}"
        return self._json("GET", f"/api/v1/boards/{_segment(board_id, 'board_id')}/tasks/{_segment(task_id, 'task_id')}/events{cursor}")

    def list_candidate_sets(self, board_id: str, task_id: str) -> JsonObject:
        return self._json("GET", f"/api/v1/boards/{_segment(board_id, 'board_id')}/tasks/{_segment(task_id, 'task_id')}/candidate-sets")

    def preview_candidate_set(self, board_id: str, candidate_set_id: str) -> JsonObject:
        return self._json("GET", f"/api/v1/boards/{_segment(board_id, 'board_id')}/candidate-sets/{_segment(candidate_set_id, 'candidate_set_id')}/preview")

    def apply_candidate_set(
        self,
        board_id: str,
        candidate_set_id: str,
        *,
        idempotency_key: str,
        expected_base_board_sequence: int,
    ) -> JsonObject:
        return self._json(
            "POST",
            f"/api/v1/boards/{_segment(board_id, 'board_id')}/candidate-sets/{_segment(candidate_set_id, 'candidate_set_id')}/apply",
            {"idempotencyKey": idempotency_key, "expectedBaseBoardSequence": expected_base_board_sequence},
            frozenset((409,)),
        )

    def list_artifact_revisions(self, project_id: str, artifact_id: str) -> JsonObject:
        return self._json("GET", f"/api/v1/projects/{_segment(project_id, 'project_id')}/artifacts/{_segment(artifact_id, 'artifact_id')}/revisions")

    def get_artifact_revision(self, project_id: str, artifact_id: str, revision_id: str) -> JsonObject:
        return self._json("GET", f"/api/v1/projects/{_segment(project_id, 'project_id')}/artifacts/{_segment(artifact_id, 'artifact_id')}/revisions/{_segment(revision_id, 'revision_id')}")

    def get_artifact_export(
        self,
        project_id: str,
        artifact_id: str,
        revision_id: str,
        format: ArtifactExportFormat,
    ) -> ArtifactExport:
        export_format = _export_format(format)
        response = self._request(
            "GET",
            f"/api/v1/projects/{_segment(project_id, 'project_id')}/artifacts/{_segment(artifact_id, 'artifact_id')}/revisions/{_segment(revision_id, 'revision_id')}/exports/{export_format}",
            None,
            self._max_download_bytes,
        )
        media_type = response.headers.get("content-type", "application/octet-stream").split(";", 1)[0].strip().lower()
        if media_type == "application/json":
            return InlineArtifactExport("inline", export_format, _json_object(response.body))
        return BinaryArtifactExport(
            "binary",
            export_format,
            response.body,
            media_type,
            _filename(response.headers.get("content-disposition")),
            response.headers.get("x-canvas-content-hash"),
        )

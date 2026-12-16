from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, NotRequired, TypeAlias, TypedDict

JsonValue: TypeAlias = None | bool | int | float | str | list["JsonValue"] | dict[str, "JsonValue"]
JsonObject: TypeAlias = dict[str, JsonValue]

HttpMethod: TypeAlias = Literal["GET", "POST", "DELETE"]
ArtifactExportFormat: TypeAlias = Literal["svg", "png", "html", "zip", "pdf", "pptx", "docx", "xlsx"]
NativeExportFormat: TypeAlias = Literal["png", "jpeg", "svg", "pdf", "poster", "glb", "stl", "scene"]
CanvasOrganizationAction: TypeAlias = Literal[
    "create_frame",
    "update_frame",
    "delete_frame",
    "move_element",
    "move_frame",
    "set_bookmark",
]


class CanvasSummary(TypedDict, total=False):
    canvasId: str
    title: str
    intent: str
    updatedAt: str
    prototypeCount: int
    conversationCount: int


class CanvasListResponse(TypedDict):
    canvases: list[CanvasSummary]
    readOnly: NotRequired[bool]


class CreateCanvasInput(TypedDict):
    canvasId: str
    title: str
    intent: str


class CanvasOrganizationChild(TypedDict):
    elementId: str
    x: float
    y: float


class CanvasOrganizationFrameBounds(TypedDict):
    x: float
    y: float
    width: float
    height: float


class CanvasOrganizationFrameFields(TypedDict, total=False):
    name: str
    collapsed: bool
    bookmarked: bool


class CanvasOrganizationInput(TypedDict):
    action: CanvasOrganizationAction
    idempotencyKey: str
    clientTimestamp: str
    expectedBoardRevision: int
    name: NotRequired[str]
    frame: NotRequired[CanvasOrganizationFrameBounds]
    children: NotRequired[list[CanvasOrganizationChild]]
    frameId: NotRequired[str]
    elementId: NotRequired[str]
    fields: NotRequired[CanvasOrganizationFrameFields]
    x: NotRequired[float]
    y: NotRequired[float]
    frameWidth: NotRequired[float]
    frameHeight: NotRequired[float]
    bookmarked: NotRequired[bool]


@dataclass(frozen=True, slots=True)
class NativeExportDownload:
    bytes: bytes
    media_type: str
    filename: str | None = None
    content_hash: str | None = None


@dataclass(frozen=True, slots=True)
class TransportRequest:
    method: HttpMethod
    url: str
    headers: dict[str, str]
    body: bytes | None
    timeout_seconds: float
    maximum_bytes: int


@dataclass(frozen=True, slots=True)
class TransportResponse:
    status_code: int
    headers: dict[str, str]
    body: bytes


@dataclass(frozen=True, slots=True)
class BinaryArtifactExport:
    kind: Literal["binary"]
    format: ArtifactExportFormat
    bytes: bytes
    media_type: str
    filename: str | None = None
    content_hash: str | None = None


@dataclass(frozen=True, slots=True)
class InlineArtifactExport:
    kind: Literal["inline"]
    format: ArtifactExportFormat
    value: JsonObject
    media_type: Literal["application/json"] = "application/json"


ArtifactExport: TypeAlias = BinaryArtifactExport | InlineArtifactExport

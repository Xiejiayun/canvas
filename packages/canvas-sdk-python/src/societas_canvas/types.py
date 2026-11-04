from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, TypeAlias

JsonValue: TypeAlias = None | bool | int | float | str | list["JsonValue"] | dict[str, "JsonValue"]
JsonObject: TypeAlias = dict[str, JsonValue]

ArtifactExportFormat: TypeAlias = Literal["svg", "png", "html", "zip", "pdf", "pptx", "docx", "xlsx"]
NativeExportFormat: TypeAlias = Literal["png", "jpeg", "svg", "pdf", "poster", "glb", "stl", "scene"]


@dataclass(frozen=True, slots=True)
class NativeExportDownload:
    bytes: bytes
    media_type: str
    filename: str | None = None
    content_hash: str | None = None


@dataclass(frozen=True, slots=True)
class TransportRequest:
    method: Literal["GET", "POST"]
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

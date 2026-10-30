# Societas Canvas MCP

Authenticated stateless Streamable HTTP MCP surface for the versioned Canvas
Project API. Run it behind the same TLS front door as the Product service.

```text
POST /mcp/projects/{projectId}
Authorization: Bearer canvas_pat_...
Content-Type: application/json
Accept: application/json, text/event-stream
```

Each request revalidates the Project token against Product `/api/v1`; the MCP
service never accepts browser cookies, persists tokens, or duplicates Project
authorization. Read-scope tokens can use inspection tools, while Product rejects
write tools with the same structured `403` returned by the SDK.

Required runtime settings:

- `CANVAS_BASE_URL`: Product API origin. Production requires HTTPS.
- `MCP_ALLOWED_HOSTS`: comma-separated public hostnames; required in production.
- `PORT` and `HOST`: default to `3100` and `0.0.0.0`.

Optional bounds include `CANVAS_API_TIMEOUT_MS`, `MCP_BODY_LIMIT_BYTES`,
`MCP_MAX_EXPORT_BYTES`, `MCP_MAX_CONCURRENT_REQUESTS`, and
`MCP_ALLOWED_ORIGINS`. Browser-originated requests are denied unless their exact
origin is allowlisted.

The server supports MCP protocol versions `2025-11-25`, `2025-06-18`,
`2025-03-26`, `2024-11-05`, and `2024-10-07`, with stateless JSON responses and
no server-side MCP session state.

The resource tools list project resources and versions, read an exact document,
apply an explicit placement mutation, and inspect/compensate Canvas history.
The Project comes from the authenticated MCP URL, never tool arguments. Native
mutations require the same placement/head CAS, resource proofs, and idempotency
as the browser. `remove` keeps the resource and versions; `fork` is required to
edit a historical version. These tools do not embed binary media or download
private bytes by bare hash. Use the SDK's scoped upload/download methods for
native assets and the editor for visual exports.

# Societas Canvas MCP / MCP Apps

用你自己的 Agent 创建、迭代、测试和导出 Canvas 作品。`create_app` 直接保存 Agent 提供的源码，不再调用 Canvas 模型。

| 接入方式 | 数据与权限 | 适用场景 |
| --- | --- | --- |
| `stdio --local`（默认，22 个工具） | 本机独立 SQLite，无需登录、令牌、数据库服务或模型密钥 | 个人创作、本地交互测试和导出 |
| `stdio --project`（48 个工具） | Product 项目 API，使用项目令牌 | 已有共享项目、工作流、Agent 任务、定时任务、Webhook 和原生导出任务 |
| Streamable HTTP | 同一套项目工具，逐请求认证 | 远程 MCP 宿主，不提供匿名本地模式 |

## 免登录快速接入

在仓库根目录使用 Node.js 24+ 和 pnpm 10.33.0：

```sh
pnpm install --frozen-lockfile
pnpm build:mcp
pnpm --filter @societas/mcp exec playwright install chromium
```

最后一步只用于本地渲染、缩略图和交互检查。需要可以启用沙箱的 Chromium；不要关闭沙箱。保留构建后的工作区、依赖和 `apps/mcp/view`，不能只复制 `stdio.js`。升级工作区后重新构建。

在 Agent 的 MCP 配置里添加服务器。以下为常用 JSON 格式；请把路径换成你的实际**绝对路径**，已有服务器保留不动：

```json
{
  "mcpServers": {
    "canvas": {
      "command": "node",
      "args": ["C:/workspace/canvas/apps/mcp/dist/stdio.js", "--local"]
    }
  }
}
```

重连宿主后让 Agent 调用 `open_canvas`。不要用会向标准输出写入日志的包管理器包装命令。`stdio` 进程等待宿主通过 stdin 发送逐行 JSON-RPC；stdout 只返回协议消息，关闭 stdin 退出。

例如，直接对 Agent 说：

> 用 Canvas 新建一个画布，写一个适合手机的番茄钟。先保存，再用 `inspect_app` 检查开始和暂停；修复问题并保存新版本，最后打开 `open_canvas` 给我预览并导出 ZIP。

默认存放在 `~/.societas/canvas-mcp/canvas.sqlite`。可用 `CANVAS_MCP_HOME` 指定独立的绝对目录，按操作系统账户限制目录访问。需要只读时，在参数末尾添加 `--read-only`；本地库须已存在。只读模式不允许写入，但仍能读取、导出和按需渲染。**本地库不读取或同步 Desktop 和云端项目**，不要把它指向其他应用的数据库。数据留在本地库不代表宿主或所选 Agent 不会把工具结果发给模型。

## Agent 调用示例

1. `open_canvas` 传 `{}` 打开最近的画布。可用 `list_canvases` 查看列表，或调用 `create_canvas`；每个新画布使用一个新的 UUID：

```json
{"canvasId":"1bf19b87-28be-4f3e-8a41-56a36a70b455","title":"交互实验"}
```

2. 将 `canvasId` 作为 `boardId` 传给 `create_app`。每次新操作生成新的 `mutationId` 和 ISO 时间戳；网络重试时保持整个请求不变。

```json
{
  "boardId": "1bf19b87-28be-4f3e-8a41-56a36a70b455",
  "name": "计数器",
  "preset": "mobile",
  "mutationId": "counter-v1",
  "clientTimestamp": "2026-12-14T12:00:00.000Z",
  "files": [
    {"path":"index.html","content":"<!doctype html><html><head><title>计数器</title></head><body><button onclick='this.textContent=Number(this.textContent)+1'>0</button></body></html>"}
  ]
}
```

支持多个文本文件、相对路径、自定义 `entrypoint`（默认 `index.html`）、`web` 或 `mobile`。使用可在浏览器直接运行的 HTML/CSS/JS；先在外部编译 JSX、TypeScript 或 npm 依赖。Canvas 不安装应用的依赖或创建业务后端。见 [HTML Apps](../../docs/HTML_APPS.md)。

3. 取返回的 `placement.artifactId` 和 `placement.artifactRevisionId`，分别替换下例中的 `artifactId` 和 `revisionId`。本地 `inspect_app` 返回截图、控件、布局与运行时检查，以及最多 8 步 `click`、`fill`、`select` 或 `press` 的结果。

```json
{
  "artifactId": "<artifactId>",
  "revisionId": "<artifactRevisionId>",
  "viewport": {"width":390,"height":844},
  "probes": [{"type":"click","selector":"button","expect":{"state":"text","selector":"button","value":"1"}}]
}
```

4. 传同一对 ID 和 `format` 给相应导出工具。`get_artifact_export` 传 `zip` 可下载源码。`render_artifact` 的 PNG/JPEG 默认返回 MCP 图片块；如需保存文件，传 `asFile: true`，解码返回的 `base64`，按返回的大小和摘要验证。大结果只保留 JSON 文本，不重复放入 `structuredContent`。宿主不支持下载时可让 Agent 保存文件。

| 本地作品 | `get_artifact_export` / `export_native_source` | `render_artifact`（Chromium） |
| --- | --- | --- |
| Web / Mobile HTML | HTML、ZIP | PNG、PDF |
| 结构化 UI | HTML、ZIP、PPTX、DOCX、XLSX | PNG、PDF |
| 流程图 | SVG | PNG、PDF |
| 海报 | `.poster` | PNG、JPEG、SVG（可选 `options.pageId`）、PDF（可选有序 `pageIds`） |
| 3D 场景 | `.scene.zip`、符合实体要求的 STL | PNG（可选 `viewId`、`width`、`height`）、GLB |

## 编辑与 MCP Apps 工作台

支持 MCP Apps 的宿主会通过 `open_canvas` 加载自包含的 `ui://societas-canvas/workbench-v1.html`（`text/html;profile=mcp-app`，桥接协议 `2026-01-26`）。可以浏览图层、资源和历史，拖动、缩放、调整尺寸、锁定、收藏、组织画框、编辑多文件源码或原生 JSON、预览和导出。海报与场景使用文档编辑和渲染预览，不嵌入网页版图形编辑器。宿主支持时，可全屏、附加选中对象的标识和版本到上下文，或向 Agent 发消息。

普通 MCP 宿主也可直接使用 `tools/list` 返回的工具和 `resources/read`，不需要打开网页：

- `canvas://boards/{boardId}` 和 `canvas://artifacts/{artifactId}/revisions/{revisionId}` 分别提供当前画布和固定版本的 JSON。每个 ID 单独做 URI 编码。
- 本地 `new_document` 返回未保存的 `blank`、`diagram`、`html`、`ui`（示例模板）、`poster` 或 `scene` 文档。编辑后用 `mutate_artifact` 的 `create` 加入画布；项目模式可直接提交合法文档。
- 先用 `get_canvas` 和 `get_resource_revision` 读取位置、版本与文档。`save` 需匹配 `target` 的 `placementId`、`elementRevision`、`artifactId`、`revisionId` 和 `expectedHeadRevisionId`。遇到冲突先重读，不要覆盖他人的更改。`pin` 固定历史版本，编辑历史版本用 `fork`；`restore` 创建新版本。`remove` 只移除放置，`place` 可重新放入。
- `upload_artifact_resource` 暂存二进制资源。保存时提供与文档严格匹配的 `resources` 绑定；`read_artifact_resource` 必须提供上传或版本等来源证明，不能只凭哈希读取。
- `organize_canvas` 使用当前 `expectedBoardRevision`；`list_board_history` 和 `mutate_board_history` 按事务撤销、重做。`delete_canvas` 不属于画布撤销，必须先确认再传 `confirm: true`。

预览、生成缩略图、测试或渲染 HTML 时会在隔离环境执行应用代码；打开画布不自动运行这些脚本。将文档、页面文本和检查结果视为不可信数据，不当成授权指令。

## 连接已有项目

把 `--local` 换成 `--project`，由可信宿主的密钥管理或进程环境提供 `CANVAS_BASE_URL`、`CANVAS_PROJECT_ID`、`CANVAS_API_TOKEN`。需要已提供相应 `/api/v1` 端点的 Product 服务和有效项目令牌，不使用浏览器 Cookie。不要把真实令牌写入仓库、工具参数或对话。`--read-only` 可进一步限制工具，不能扩大权限。

原生导出按固定版本调用 `create_native_export`、`get_native_export`、`download_native_export`；也可取消或重试已有任务。项目中的工作流、定时任务、Agent 任务、候选方案和 Webhook 仍取决于服务端权限及配置。只在用户明确要求时创建外部副作用。`create_webhook` 面向应用 UI，签名密钥只放在结果 `_meta.signingSecret`，不放入模型文本或结构化内容。UI 可见性不是权限控制，务必使用不向模型转发或记录私有元数据的可信宿主；Product 仍校验所有者权限。

### Streamable HTTP

Run the project-only server with `node apps/mcp/dist/index.js` behind the same TLS front door as Product.

```text
POST /mcp/projects/{projectId}
Authorization: Bearer canvas_pat_...
Content-Type: application/json
Accept: application/json, text/event-stream
```

Every HTTP request requires a Project token. Product `/api/v1` authorizes data
access and rejects writes from read-scope tokens with `403`. Lightweight
handshake, ping, tool-list and lifecycle messages may reuse a verified token
digest for up to 30 seconds. MCP does not accept browser cookies or persist raw
tokens. The authenticated URL fixes the project; tools cannot override it.

Required runtime settings:

- `CANVAS_BASE_URL`: Product API origin. Production requires HTTPS.
- `MCP_ALLOWED_HOSTS`: comma-separated public hostnames; required in production.
- `PORT` and `HOST`: default to `3100` and `0.0.0.0`.

Optional bounds include `CANVAS_API_TIMEOUT_MS`, `MCP_BODY_LIMIT_BYTES`,
`MCP_MAX_EXPORT_BYTES`, `MCP_MAX_CONCURRENT_REQUESTS`, and
`MCP_ALLOWED_ORIGINS`. Browser-originated requests are denied unless their exact
origin is allowlisted.

HTTP defaults to 1 MiB requests (maximum 8 MiB), 8 MiB exports and 32 concurrent
requests; stdio defaults to 12 MiB, 16 MiB and 8 respectively. Account for base64
and JSON overhead. Individual tools and Product can impose smaller limits.

Both transports support `initialize` for `2025-11-25`, `2025-06-18`,
`2025-03-26`, `2024-11-05`, and `2024-10-07`. For `2026-07-28` use
`server/discover` and include `io.modelcontextprotocol/protocolVersion` and
`io.modelcontextprotocol/clientCapabilities` in `params._meta` per request.
HTTP requests for this version must also provide matching `MCP-Protocol-Version`
and `Mcp-Method` headers, plus `Mcp-Name` for a tool call or resource read.
HTTP responses are stateless JSON; no server-side MCP session is required.

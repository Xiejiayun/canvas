# Canvas Innovation

> Historical proposal, archived on 2026-10-29. The original text below is
> preserved for context; its repository boundaries and capability inventory are
> obsolete. See the [current product README](../../README.md).

> Status: Proposed
> Updated: 2026-07-16
> Audience: product, design, engineering, and AI platform teams

## 1. Executive decision

Societas Canvas will evolve from a self-contained diagram Skill into an AI-native,
multi-user creative canvas for product and design teams.

The target product combines four capabilities:

1. A professional infinite canvas with reliable direct manipulation.
2. A structured, selection-aware AI Agent that edits the same document as humans.
3. Mixed artifacts: diagrams, text, images, HTML/UI, video, and 3D.
4. Azure-hosted persistence, collaboration, jobs, security, and delivery.

A Skill alone cannot provide the final product. A Skill can understand requests and
orchestrate tools, but it cannot safely own persistent projects, authentication,
real-time collaboration, asynchronous media jobs, provider credentials, HTML
sandboxing, version history, or audit records.

The existing Canvas Skill remains supported as:

- The natural-language entry point.
- The Canvas MCP client.
- The semantic diagram generator and validator.
- A standalone HTML/SVG/PNG/Draw.io fallback.

The cloud product will live in a separate private repository. This public repository
continues to own the Skill and CanvasIR diagram implementation.

## 2. Current foundation and boundary

The current implementation follows this contract:

```text
Prompt -> CanvasIR v1 -> self-contained Konva HTML -> SVG / PNG / Draw.io
```

CanvasIR v1 currently models:

- Architecture diagrams.
- Sequence diagrams.
- Flowcharts.
- Brainstorms and mind maps.
- Nodes, groups, ports, semantic connectors, themes, accessibility, and exports.

The current editor already provides useful foundations:

- Infinite-workspace behavior.
- Explicit 25% to 200% zoom controls.
- Drag, resize, connection, edge editing, and layout switching.
- Self-contained HTML save and reopen.
- SVG, PNG, JSON, and Draw.io export.
- Semantic, geometry, accessibility, and visual quality checks.
- Cached routes and localized edge redraw for larger diagrams.

The current implementation is not a general creative platform:

- The canonical model is diagram-specific.
- State lives inside one HTML artifact.
- Editing is primarily single-user and single-selection.
- There is no project database, asset service, role model, or collaboration server.
- There is no durable cross-session undo history or Agent operation protocol.
- HTML, image, video, and 3D artifacts do not have independent revision models.

CanvasIR v1 must remain diagram-specific. It must not be expanded into a universal
media schema. The cloud platform embeds CanvasIR through a dedicated DiagramElement.

## 3. Competitive findings

The competitive set represents three different product categories. The target
architecture must combine their useful patterns without flattening them into one
unstructured document.

| Product | Confirmed capability | Design lesson |
| --- | --- | --- |
| [Notion HTML Blocks](https://www.notion.com/releases/2026-07-01) | Agents create interactive HTML blocks that remain inside collaborative documents | HTML must be a sandboxed, versioned artifact hosted by a persistent product |
| [Google Mixboard](https://blog.google/innovation-and-ai/models-and-research/google-labs/create-presentations-with-nano-banana-pro-in-mixboard-and-more/) | Open visual boards, image/text generation, natural-language edits, masks, references, multiple boards, and presentations | Board state, binary assets, edit recipes, and model jobs must be separate |
| [Google Stitch](https://blog.google/innovation-and-ai/models-and-research/google-labs/stitch-ai-ui-design/) | AI-native infinite UI canvas, project context, parallel ideas, prototypes, DESIGN.md, voice edits, and developer exports | UI generation needs structured project context and a design-system-aware artifact model |
| [stitch-skills](https://github.com/google-labs-code/stitch-skills) | Skills depend on a persistent Stitch MCP server | A Skill is an orchestration layer, not the editor runtime |
| [Lovart](https://www.lovart.ai/) | Touch Edit, editable text, visual research, and style consistency | Local edits must preserve unaffected content and design intent |
| [Manus Design](https://manus.im/tools/ai-design) | Object-level editing, image/video/3D generation, research, and one-click media tools | Selection context and media tools must be unified through one Agent contract |
| [Genspark Design](https://genspark.ai/tools/ai-design-generator) | Prompt/template generation, references, voice input, background removal, and retouching | Fast generation is valuable, but cannot replace professional direct editing |
| [FigJam Live Code](https://github.com/colebemis/figjam-live-code-block) | A widget uses the host platform's synchronized state and collaboration | Plugins and Skills can reuse a host, but cannot replace the host platform |
| [html2canvas](https://github.com/niklasvh/html2canvas) | DOM cloning, CSS interpretation, and raster output | It is suitable for thumbnails and export fallback, not canonical editing |

The public openLovart repository currently contains only a project description and
is not a usable implementation reference.

## 4. Product goals

### 4.1 Primary users

- Product designers exploring product directions.
- Product managers combining research, flows, diagrams, and prototypes.
- Creative teams producing campaign and brand assets.
- Engineers consuming diagrams, HTML, React, and design tokens.

### 4.2 Required outcomes

Users must be able to:

- Create a board from a prompt, reference files, or an empty canvas.
- Add, select, move, resize, rotate, group, align, duplicate, and delete objects.
- Edit one selected region with AI without regenerating the entire board.
- Generate multiple variants while preserving the current direction.
- Collaborate in real time and comment on elements or coordinates.
- Undo human and Agent changes.
- Restore a historical checkpoint.
- Export design and developer deliverables.
- Understand which model, prompt, source, and revision produced an asset.

### 4.3 Supported element categories

- Shape, text, connector, frame, and group.
- Image and image-edit recipe.
- Diagram backed by CanvasIR v1.
- HTML/UI artifact backed by a structured UI model.
- Video backed by source clips and a simple timeline.
- 3D backed by GLB and view/material settings.

### 4.4 Explicit non-goals

- Reimplementing Photoshop, Premiere, Blender, Figma, or After Effects.
- Making CanvasIR a universal media document.
- Using generated screenshots as canonical state.
- Promising lossless visual round-tripping for arbitrary imported React code.
- Letting Agents execute arbitrary JavaScript in the editor.
- Storing provider secrets in the browser, Skill, or exported document.
- Depending on tldraw or another production-restricted canvas SDK.
- Requiring AKS for the first production version.

## 5. Azure-native target architecture

All cloud infrastructure runs on Azure. Exact resource names, regions, SKUs, and
existing resource IDs will be supplied only when the relevant implementation phase
begins.

```mermaid
flowchart LR
    Domain["canvas.your-domain.com"] --> FrontDoor["Azure Front Door and WAF"]
    FrontDoor --> Web["Container App: Web"]
    FrontDoor --> API["Container App: API"]
    FrontDoor --> Collab["Container App: Collaboration"]
    FrontDoor --> MCP["Container App: MCP"]

    Skill["Canvas Skill"] --> MCP
    Web --> API
    Web --> Collab
    MCP --> Agent["Container App: Agent"]
    API --> Operations["Board operation service"]
    Collab --> Operations
    Agent --> Operations

    Operations --> Postgres["Azure PostgreSQL Flexible Server"]
    Operations --> Blob["Azure Blob Storage"]
    Operations --> Redis["Azure Managed Redis"]

    Agent --> Bus["Azure Service Bus"]
    Bus --> Jobs["Azure Container Apps Jobs"]
    Jobs --> Foundry["Azure AI Foundry / Azure OpenAI"]
    Jobs --> Blob

    KeyVault["Azure Key Vault"] --> API
    KeyVault --> Agent
    Monitor["Application Insights"] --> Web
    Monitor --> API
    Monitor --> Agent
    Monitor --> Jobs
```

### 5.1 Azure service mapping

| Logical capability | Azure implementation |
| --- | --- |
| Web application | Azure Container Apps |
| API, Agent, and MCP | Azure Container Apps |
| Yjs collaboration | Hocuspocus on Azure Container Apps |
| Cross-replica presence and pub/sub | Azure Managed Redis |
| Metadata, history, and job records | Azure Database for PostgreSQL Flexible Server |
| Original assets, revisions, and exports | Azure Blob Storage |
| Durable background messages | Azure Service Bus |
| Generation, rendering, and transcoding | Azure Container Apps Jobs |
| Container images | Azure Container Registry |
| Secrets and provider configuration | Azure Key Vault |
| User identity | Microsoft Entra External ID |
| Default model surface | Azure AI Foundry and Azure OpenAI |
| Edge routing, TLS, and WAF | Azure Front Door |
| Metrics, logs, and traces | Application Insights and Log Analytics |
| Infrastructure as code | Bicep and Azure Developer CLI |
| CI/CD authentication | GitHub Actions OIDC and managed identity |

### 5.2 Resource injection

Infrastructure must not discover or modify unrelated Azure resources automatically.
Bicep accepts explicit existing-resource IDs or creates a resource when no compatible
resource is supplied.

```text
AZURE_SUBSCRIPTION_ID
AZURE_LOCATION
AZURE_ENVIRONMENT_NAME
ROOT_DOMAIN

EXISTING_ACR_RESOURCE_ID
EXISTING_KEY_VAULT_RESOURCE_ID
EXISTING_POSTGRES_RESOURCE_ID
EXISTING_STORAGE_ACCOUNT_RESOURCE_ID
EXISTING_REDIS_RESOURCE_ID
EXISTING_SERVICE_BUS_RESOURCE_ID
EXISTING_LOG_ANALYTICS_RESOURCE_ID
EXISTING_AI_FOUNDRY_RESOURCE_ID
```

### 5.3 Domain design

Use one primary origin to simplify authentication, cookies, WebSockets, and CORS.

```text
https://canvas.<ROOT_DOMAIN>/             Web application
https://canvas.<ROOT_DOMAIN>/api/*        Application API
wss://canvas.<ROOT_DOMAIN>/collab/*       Yjs collaboration
https://canvas.<ROOT_DOMAIN>/mcp/*        Authenticated MCP endpoint
```

DNS remains at the user's current registrar unless Azure DNS is explicitly supplied.
Deployment outputs the required CNAME and TXT verification records but never moves
the domain automatically.

## 6. Core document and operation contracts

### 6.1 BoardDocument

```ts
interface BoardDocument {
  schemaVersion: 1;
  id: string;
  projectId: string;
  title: string;
  revision: number;
  designSystemId?: string;
  viewport: Viewport;
  elements: Record<string, BoardElement>;
}

type BoardElement =
  | ShapeElement
  | TextElement
  | ConnectorElement
  | FrameElement
  | GroupElement
  | ImageElement
  | HtmlArtifactElement
  | DiagramElement
  | VideoElement
  | Model3dElement;

interface ElementBase {
  id: string;
  parentId?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  zIndex: number;
  locked: boolean;
  hidden: boolean;
}
```

Binary content is never embedded in BoardDocument. Media elements reference immutable
AssetRevision or ArtifactRevision records.

### 6.2 Board transactions

```ts
interface BoardTransaction {
  boardId: string;
  baseRevision: number;
  actor: {
    type: "human" | "agent" | "system";
    id: string;
  };
  idempotencyKey: string;
  operations: BoardOperation[];
}

type BoardOperation =
  | CreateElement
  | UpdateElement
  | DeleteElement
  | TransformElements
  | ReorderElements
  | GroupElements
  | UngroupElements
  | ConnectElements
  | ReplaceArtifactRevision
  | SetDesignSystem;
```

Every human and Agent edit must:

1. Pass schema, tenant, and role validation.
2. Execute inside one Yjs transaction.
3. Append an audit record.
4. Produce one logical undo entry.
5. Be safe to retry with the same idempotency key.

An Agent result based on an obsolete revision cannot overwrite newer human work. It
becomes a candidate revision that the user may apply or discard.

If a generation finishes after its target was deleted, the output moves to the
project asset tray instead of recreating the element.

### 6.3 Artifact revisions

```ts
interface ArtifactRevision {
  id: string;
  artifactId: string;
  version: number;
  kind: "image" | "ui" | "video" | "model3d";
  sourceAssetIds: string[];
  blobPath: string;
  editRecipe?: unknown;
  provenance: {
    actorId: string;
    provider?: string;
    model?: string;
    jobId?: string;
    createdAt: string;
  };
}
```

Original uploads are immutable. Crop, masks, filters, timeline decisions, and
material/camera settings are stored as non-destructive recipes.

## 7. Design implementation plan

This section defines how the product should be implemented. It is intentionally
separate from the current Skill runtime.

### 7.1 Product shell

The application uses a three-region editor:

```text
+----------------------+--------------------------------+----------------------+
| Project / asset rail | Infinite canvas                | Context inspector    |
|                      |                                |                      |
| Boards               | Selection and direct editing   | Properties           |
| Assets               | Agent results and variants     | Layers               |
| Versions             | Collaboration presence         | Comments              |
+----------------------+--------------------------------+----------------------+
| Prompt bar / task progress / generation jobs / notifications               |
+----------------------------------------------------------------------------+
```

The canvas remains the primary surface. Panels are collapsible and must not shrink
the working area below a usable viewport.

Primary tools:

- Select and marquee.
- Hand/pan.
- Text.
- Shape/frame.
- Connector.
- Upload.
- Diagram.
- HTML/UI.
- Comment.
- AI edit on selection.

The UI must expose autosave state, current collaborators, version recovery, export,
and background-job progress without requiring a developer console.

### 7.2 Frontend module boundaries

```text
apps/web
  app/                      Next.js routes and authenticated shell
  features/board/           board loading, camera, selection, commands
  features/assets/          uploads, asset tray, revisions
  features/agent/           prompts, variants, job progress
  features/comments/        threads and coordinate anchors
  features/export/          export dialog and job results
  renderers/konva/          shapes, frames, images, diagrams, connectors
  renderers/dom/            rich text, HTML iframe, active video
  renderers/three/          active 3D viewer
  state/                    Yjs bindings and local ephemeral UI state
```

Shared application code must not import Azure SDKs. Azure-specific code stays in
server adapters and infrastructure.

### 7.3 Rendering layers

```text
Interaction layer     selection, guides, handles, comments, remote cursors
DOM overlay layer     rich text, HTML iframe, active video
WebGL overlay         active 3D viewer
Konva node layer      shapes, frames, images, diagrams
Konva edge layer      connectors and semantic diagram routes
Background layer      canvas grid and viewport
```

Rules:

- Konva owns the shared camera transform.
- DOM and WebGL overlays derive their screen rectangles from that camera.
- Only visible elements are mounted.
- Unselected HTML, video, and 3D elements render cached thumbnails.
- The selected element may be promoted to a dedicated interaction layer.
- Dragging updates only the selected element and connected edges.
- Remote cursors and comments never trigger full scene redraw.

### 7.4 Selection and direct manipulation

The first professional editing milestone includes:

- Click, Shift-click, and marquee multi-select.
- Drag, resize, and rotate.
- Copy, paste, duplicate, and delete.
- Group and ungroup.
- Lock and hide.
- Bring forward, send backward, and explicit layer ordering.
- Align left/center/right and top/middle/bottom.
- Distribute horizontally and vertically.
- Smart guides, grid snapping, and configurable snap tolerance.
- Keyboard movement with normal and precision steps.
- Search by label, type, tag, or artifact metadata.
- Minimap and fit-to-selection.

All commands produce typed BoardOperations. UI code must not mutate element records
directly.

### 7.5 Undo, history, and recovery

Three different concepts must remain separate:

1. Per-user undo/redo for recent logical transactions.
2. Collaborative CRDT synchronization for concurrent edits.
3. Durable project checkpoints for recovery and audit.

Dragging may emit frequent transient updates, but drag-end commits one logical
history entry. An Agent batch similarly commits as one transaction.

Checkpoints are created:

- At a configurable time interval.
- Before destructive migrations.
- Before applying an Agent change across multiple artifacts.
- On explicit user request.

### 7.6 Collaboration

Yjs is the live shared state. Hocuspocus authenticates every connection against the
project role before loading the document.

Presence contains only ephemeral data:

- User identity and color.
- Cursor position.
- Current selection IDs.
- Current viewport.
- Editing mode.

Presence is never written into BoardDocument.

Comments are durable records anchored to either:

- An element ID and optional local point.
- A board coordinate.

Deleting an element preserves its comment thread as resolved/orphaned history rather
than silently deleting the discussion.

### 7.7 Diagram integration

DiagramElement stores:

- A CanvasIR document reference.
- A rendered preview revision.
- Diagram bounds and board transform.
- The active CanvasIR schema version.

Double-clicking enters diagram mode. Diagram editing continues to use CanvasIR
semantics, validators, routing, and exports. Leaving diagram mode commits one
ReplaceArtifactRevision operation to the parent board.

Existing standalone Canvas files remain importable and exportable without requiring
the cloud platform.

### 7.8 Image editing

ImageElement stores the original asset plus a non-destructive recipe:

```ts
interface ImageEditRecipe {
  crop?: Rect;
  rotation?: number;
  flipX?: boolean;
  flipY?: boolean;
  opacity?: number;
  maskAssetId?: string;
  adjustments?: {
    brightness?: number;
    contrast?: number;
    saturation?: number;
  };
}
```

AI regional editing flow:

1. User selects an image and paints or selects a region.
2. The client uploads a mask asset.
3. The Agent creates a CreativeTask referencing image, mask, and prompt.
4. The UI inserts a non-canonical progress placeholder.
5. The job produces a new ArtifactRevision.
6. The user previews before replacing the active revision.

### 7.9 HTML and UI editing

Agent-created UI uses a structured UIArtifact component tree as canonical state.

```ts
interface UIArtifact {
  schemaVersion: 1;
  rootNodeId: string;
  nodes: Record<string, UINode>;
  interactions: UIInteraction[];
  designSystemId?: string;
}
```

The visual editor modifies component properties, layout rules, content, and style
AST nodes. The same artifact generates:

- Sandboxed preview HTML.
- Static HTML export.
- React component export.
- A screenshot thumbnail.

HTML runs on a separate iframe origin with:

- A restrictive Content Security Policy.
- Restricted sandbox permissions.
- A typed postMessage bridge.
- Explicit network allowlists.
- No access to host cookies, local storage, or authentication tokens.

Imported arbitrary HTML/React that cannot be normalized remains a code artifact. It
supports code and prompt editing but must not claim lossless visual round-tripping.

### 7.10 Video editing

The first video scope is asset-level professional editing:

- Upload or generated video.
- Preview and poster frame.
- Trim in/out.
- Split into segments.
- Reorder segments.
- Basic text/caption overlay.
- Basic volume and mute.
- MP4 export.

The canonical video artifact stores clip references and timeline instructions.
FFmpeg execution occurs only in Container Apps Jobs.

Multi-track compositing, advanced keyframes, color grading, and audio production are
explicitly deferred.

### 7.11 3D editing

The first 3D scope supports:

- GLB upload and generated GLB assets.
- Orbit, pan, and zoom.
- Camera presets.
- Position, rotation, and scale.
- Background and lighting presets.
- Limited material parameter overrides.
- PNG snapshot and GLB export.

Only the selected 3D element mounts an interactive Three.js renderer. Other 3D
elements use thumbnails.

Modeling, rigging, sculpting, and node-based material authoring are out of scope.

### 7.12 Design systems

The internal design-system source of truth uses normalized semantic tokens compatible
with DTCG concepts.

DESIGN.md is supported through a versioned import/export adapter because its
specification is still evolving.

Agents should request semantic roles such as:

- surface-primary
- surface-elevated
- text-primary
- text-muted
- action-primary
- border-default
- spacing-md
- radius-sm

Raw colors remain allowed for explicit user overrides but should not become the
default Agent behavior.

### 7.13 Agent behavior

Required MCP tools:

```text
create_board
get_board_summary
query_elements
apply_operations
generate_asset
edit_asset
create_variant
get_job
export_board
```

query_elements returns compact semantic summaries by default. Full artifact content
is returned only for explicitly requested elements.

Agents can only mutate through apply_operations. They cannot:

- Execute arbitrary JavaScript in the editor.
- Directly modify Konva nodes.
- Bypass role validation.
- Write a binary blob into BoardDocument.
- Apply stale output over a newer revision.

### 7.14 Creative provider contract

```ts
interface CreativeTask {
  kind: "image" | "video" | "model3d" | "ui" | "diagram";
  boardId: string;
  targetElementIds: string[];
  prompt: string;
  references: AssetReference[];
  constraints: CreativeConstraints;
  qualityTier: "draft" | "standard" | "premium";
}
```

Azure AI Foundry and Azure OpenAI are the default provider surface. The router keeps
external adapters possible, but the UI exposes a capability only when the required
deployment or credential is configured.

Missing image, video, or 3D models disable only that capability. They must not prevent
the rest of the canvas from working.

## 8. Backend and data design

### 8.1 Service responsibilities

| Service | Responsibility |
| --- | --- |
| Web | Authenticated product UI and editor |
| API | Projects, boards, assets, comments, exports, roles |
| Collaboration | Yjs WebSocket sessions and presence |
| MCP | Agent-facing authenticated tool surface |
| Agent | Planning, context assembly, operation generation, provider routing |
| Jobs | Generation, rendering, analysis, transcoding, and export |

The API remains the authorization boundary. Workers receive scoped job inputs and
cannot infer tenant access from a blob path alone.

### 8.2 PostgreSQL records

```text
tenants
users
memberships
projects
boards
board_snapshots
board_operations
assets
artifact_revisions
jobs
comments
exports
provider_configurations
```

### 8.3 Blob containers

```text
original-assets      private immutable uploads
derived-assets       thumbnails, proxies, and masks
artifacts            UI, image, video, and 3D revisions
exports              generated deliverables
quarantine           uploads awaiting validation
```

Clients receive short-lived scoped access. Blob account keys must never be exposed.

### 8.4 Service Bus queues

```text
creative-generation
artifact-render
media-transcode
board-export
asset-analysis
```

Each message references a PostgreSQL job record and idempotency key. Failed jobs use
bounded retry and then move to a dead-letter queue. Partial output remains isolated
until the final revision is committed.

## 9. Security and reliability

### 9.1 Identity and access

- Microsoft Entra External ID authenticates SaaS users.
- Preview environments may use a supplied Entra app registration.
- Project roles are Owner, Editor, Commenter, and Viewer.
- Azure services are accessed through managed identities.
- Secrets are read from Key Vault through RBAC.
- GitHub Actions uses federated OIDC and no Azure client secret.

### 9.2 Upload and artifact safety

- Verify declared and detected file types.
- Enforce size, resolution, duration, and model-complexity limits.
- Quarantine uploads before validation.
- Malware-scan user uploads.
- Remove active content from untrusted previews.
- Block iframe escape and unrestricted network access.
- Record external provider data transfer in job provenance.

### 9.3 Recovery

- PostgreSQL point-in-time recovery is enabled in production.
- Blob versioning and soft delete are enabled.
- Board snapshots are taken before migrations and bulk Agent edits.
- Service Bus dead-letter queues are monitored.
- Container App revisions permit immediate traffic rollback.

## 10. Private product repository layout

```text
apps/
  web/                     Next.js product and editor
  api/                     Fastify application API
  collab/                  Hocuspocus collaboration service
  mcp/                     Canvas MCP server
  agent/                   Agent orchestration service

workers/
  creative/                provider calls and asset generation
  export/                  board, UI, SVG, PDF, and image exports
  media/                   FFmpeg and media processing

packages/
  board-schema/            BoardDocument and element schemas
  operations/              BoardOperation validation and transactions
  editor-core/             camera, commands, selection, history
  ui-artifact/             UIArtifact model and code generation
  canvasir-adapter/        current diagram integration
  provider-contracts/      CreativeTask and provider adapters
  design-system/           normalized tokens and DESIGN.md adapter

infra/
  azure/                   Bicep modules and azd environments

tests/
  contract/
  collaboration/
  performance/
  visual/
  security/
```

The public canvas Skill consumes the MCP contract but does not import product
application packages.

## 11. CI/CD and environments

Environments:

```text
development   scale-to-zero where safe; one collaboration replica
staging       production topology with smaller SKUs
production    minimum replicas for web, API, and collaboration
```

Production collaboration requires Redis-backed pub/sub before Hocuspocus scales past
one replica.

One deployment workflow per environment:

1. Authenticate to Azure through GitHub OIDC.
2. Run schema, unit, security, and browser tests.
3. Build immutable container images.
4. Push images to Azure Container Registry.
5. Run Bicep what-if validation.
6. Deploy infrastructure changes.
7. Run database migration as a one-off Container Apps Job.
8. Deploy new Container App revisions.
9. Verify health, authentication, WebSocket, storage, and custom-domain TLS.
10. Shift traffic to the new revisions.
11. Roll back automatically if verification fails.

## 12. Delivery phases

### Phase 0: stabilize and benchmark

- Establish a green baseline for the existing Canvas test suite.
- Preserve CanvasIR v1 and standalone HTML behavior.
- Finalize BoardDocument and BoardOperation schemas.
- Build the same bounded prototype in tldraw and Konva/Yjs.
- Use tldraw only to measure the interaction gap.
- Remove all tldraw production code after the report.

Exit criterion: the production Konva/Yjs direction has measured interaction and
performance risks, and current Canvas behavior remains green.

### Phase 1: Azure foundation

- Create the private TypeScript monorepo.
- Add parameterized Bicep and azd environments.
- Deploy Web, API, PostgreSQL, Blob Storage, Key Vault, and monitoring.
- Configure Entra authentication and managed identities.
- Connect the custom domain after ROOT_DOMAIN is supplied.

Exit criterion: an authenticated user can create, reopen, rename, and delete a
persisted private board.

### Phase 2: professional collaborative canvas

- Add the Konva renderer and DOM overlay.
- Implement selection, transforms, groups, layers, alignment, snapping, search, and
  minimap.
- Add Hocuspocus, Yjs, Redis, comments, roles, checkpoints, and recovery.
- Integrate DiagramElement and CanvasIR.

Exit criterion: a product team can collaboratively build and export a mixed visual
board without invoking AI.

### Phase 3: Agent and image editing

- Deploy Agent and MCP services.
- Add Service Bus and Container Apps Jobs.
- Add Azure AI provider adapters and capability discovery.
- Implement prompt generation, selection-aware edits, variants, crop, mask editing,
  and background removal.

Exit criterion: every AI change is previewable, attributable, undoable, and
recoverable.

### Phase 4: HTML, video, 3D, and delivery

- Add UIArtifact visual editing and sandboxed prototypes.
- Add HTML and React exports.
- Add asset-level video editing and FFmpeg jobs.
- Add GLB viewing and asset-level 3D editing.
- Add PNG, SVG, PDF, MP4, GLB, and project export workflows.

Exit criterion: every supported element can be collaboratively created, selected,
edited, versioned, and exported.

### Phase 5: general availability

- Add quotas, cost controls, provider fallback, and administrative audit.
- Complete security review and abuse controls.
- Test database and Blob recovery.
- Add operational dashboards and alerts.
- Run invitation preview, team beta, and staged production rollout.

## 13. Acceptance gates

### 13.1 Editing performance

- 500 visible ordinary elements: frame time p95 at or below 16.7 ms.
- 1,000 mixed elements with virtualization: frame time p95 at or below 33 ms.
- Selection and drag-start latency p95 at or below 100 ms.
- Dragging updates only selected elements and directly connected edges.

### 13.2 Collaboration

- Same-region operation propagation p95 at or below 250 ms with 20 active users.
- Reconnect cannot lose acknowledged changes.
- Concurrent edits cannot silently overwrite confirmed work.
- Retry with the same idempotency key cannot duplicate an operation.

### 13.3 Agent correctness

- Agent changes are schema-valid before application.
- One Agent task creates one logical undo entry.
- Stale Agent results cannot overwrite newer revisions.
- Deleted targets are not silently resurrected.
- Failed jobs do not mutate the active board.

### 13.4 Export

- PNG, SVG, PDF, MP4, GLB, HTML, and React outputs pass format-specific validation.
- Exports reopen in their target applications.
- SVG preserves accessible title and description.
- Diagram exports retain CanvasIR semantics.
- Export jobs can retry without producing duplicate revisions.

### 13.5 Azure

- The custom domain has valid TLS.
- Collaboration WebSockets work through the production domain.
- Managed identities access only required resources.
- No Azure or provider secret appears in source, logs, exports, or browser bundles.
- Service Bus retry and dead-letter behavior is tested.
- PostgreSQL and Blob recovery are tested.
- Failed releases automatically return traffic to the previous Container App revision.
- Application Insights correlates the request, Agent task, job, and export.

## 14. Principal risks and mitigations

| Risk | Mitigation |
| --- | --- |
| The product becomes a collection of unrelated media editors | Keep BoardDocument small and move media-specific state into ArtifactRevision |
| Konva becomes overloaded by HTML, video, and 3D | Use synchronized DOM/WebGL overlays and thumbnail virtualization |
| CRDT state conflicts with durable audit/history | Treat Yjs as live state and persist validated logical transactions plus checkpoints |
| Agent edits overwrite user work | Require base revisions and candidate revisions for stale results |
| HTML previews escape the host | Separate origin, restrictive CSP, sandbox, and typed postMessage |
| Model availability differs by Azure resource | Capability registry and independent feature degradation |
| Media jobs become unreliable or expensive | Service Bus, idempotent jobs, quotas, quality tiers, and dead-letter handling |
| CanvasIR compatibility is lost | Keep CanvasIR v1 independent and integrate only through DiagramElement |
| Deployment state becomes split across workflows | One authoritative OIDC-based workflow per environment with post-deploy verification |

## 15. Inputs to request later

Implementation should request these values only when the matching phase begins:

- Azure subscription and target region.
- Existing compatible Azure resource IDs.
- Root domain and DNS-control instructions.
- Entra tenant/application configuration.
- Azure AI Foundry or Azure OpenAI deployment details.
- Required external provider credentials, if any.
- Preview tenant members and initial project roles.
- Cost ceilings and media-generation quotas.

The absence of a future Azure resource must be reported as a configuration dependency,
not worked around by silently changing the architecture.

## 16. Final decisions

- The product is a multi-user cloud SaaS for product and design teams.
- Azure is the only required cloud infrastructure.
- Azure Container Apps is preferred over AKS.
- React, TypeScript, Konva, Yjs, and Hocuspocus are the production editor stack.
- Production uses permissive open-source canvas dependencies.
- AI uses a provider-neutral task contract with Azure-first adapters.
- HTML is element-editable only when represented as UIArtifact.
- Video and 3D are professional asset-level editors, not full specialist tools.
- Design and developer exports are both required.
- The product platform lives in a separate private repository.
- The current public Canvas Skill and CanvasIR remain supported during and after the
  platform migration.

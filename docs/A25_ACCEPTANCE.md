# A25 Product Acceptance

> Historical A25 acceptance criteria, retained for traceability. This is not a
> current release gate or a record that the current checkout passed. Later
> decisions are recorded in [the A26 contract](A26_PRODUCT_CONTRACT.md), with
> supported behavior described in the [README](../README.md).

Status: implementation gate, Saturday, July 18, 2026.

## 1. Two-state information architecture

- **Home** has exactly two dominant regions: a left History / Session column and a right prompt composer.
- The prompt composer reads like a search field, accepts Enter to submit, keeps Shift+Enter for a newline, and places the Enter action on its right edge.
- Existing work appears as a session item; selecting it opens the Canvas. Home never auto-opens a recovered workspace.
- **Session** has a narrow left toolbar with a back-to-Home action. The remaining area is the Canvas; no permanent header, inspector, conversation drawer, renderer counter, or third column is allowed.

## 2. Canvas engine and canonical state

- `@xyflow/react` owns viewport, zoom, pan, artboard selection, and outer artboard movement.
- React Flow state is derived from `WorkspaceState`; it is never persisted as a second document format.
- Mobile uses stable Konsta UI iOS primitives where they improve fidelity. Konsta is a renderer, not canonical state.
- Puck remains deferred until an exact stable `@puckeditor/core` package is available from the configured registry.
- Home lazy-loads the Session editor so React Flow and Konsta JavaScript and dependency CSS are absent from the entry chunks.

## 3. Required CRUD

| Surface | Create | Edit | Move | Delete |
| --- | --- | --- | --- | --- |
| Prototype | Generate / duplicate | Rename through domain action | Drag artboard | Delete selected artboard |
| App / Web node | Text, shape, image tools | Direct text editing | Drag node or container subtree | Delete node or full subtree |
| Diagram node | Shape tool | Direct label editing | Drag node | Delete node and attached edges |
| Diagram edge | Connect two selected nodes | Preserve label/style through document | Follows endpoints | Select edge and delete |

All mutations must remain Undo/Redo compatible and serialize through the existing typed artifact adapter.

## 4. Durability

- Generation -> edit -> Keep -> PostgreSQL restart -> session reopen preserves positions, hierarchy, typography, image metadata, navigation, Diagram nodes, and Diagram edges.
- Browser storage is not canonical product data.
- Existing schema validation, deterministic generation, and cross-project authorization remain green.

## 5. Visual maturity

- One primary action per state; no duplicated controls or competing panels.
- Home has one headline, one supporting line, one prompt surface, and restrained examples.
- Session controls are icon-first, consistently sized, keyboard accessible, and explained by tooltips.
- Canvas uses calm neutral surfaces, clear selection, readable artboards, and visible zoom controls without obscuring content.
- Evidence must include 1920x1080 Home, focused Mobile, Web, and Diagram screenshots.

## 6. Simplicity and verification

- Delete legacy panel modes, duplicated CSS override layers, and custom outer pan/zoom code.
- Keep one canonical reducer/history path and one persistence adapter.
- Product lint, typecheck, tests, build, full `pnpm verify`, real PostgreSQL contracts, `git diff --check`, and live `/ready` must pass.
- The 10 Prototype / 500 object fixture remains exact and interactive after the engine migration.
- Do not push until Jeremy reviews the local Demo.

### Production renderer measurement

Measured on the local production build at 1920x1080 with `?rendererSpike=1` on Saturday, July 18, 2026. The interaction gate is an observed response within 350 ms, including a deliberate 100 ms post-action observation window.

| Gate | Result |
| --- | ---: |
| Prototype count | 10 |
| Render object count | 500 |
| Navigation DOM content loaded | 39 ms |
| Wall time until all 500 objects were present | 398 ms |
| Long tasks over 50 ms | 0 |
| Zoom response | 121 ms |
| Prototype selection response | 169 ms |
| Prototype drag response | 294 ms |
| Canvas pan response | 243 ms |

The production build also emits separate Session chunks: Home loads neither the `WorkspaceShell` JavaScript nor its React Flow / Konsta dependency CSS until a session opens.

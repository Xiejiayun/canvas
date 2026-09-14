# Native HTML Apps

The user approved making new Apps use HTML throughout generation, saving, preview, editing and export. This document records that implementation scope; it does not request another approval.

## Source of truth

Add `HtmlPrototypeDocument` to the current prototype artifact union. Its fields are `schemaVersion: 1`, `kind: "html"`, `prototypeId`, `name`, `preset: "web" | "mobile"`, `defaultViewport`, `entrypoint`, `files: GeneratedSourceFile[]`, `createdAt`, and `updatedAt`. Optional `sourceFiles` retains additional requested textual deliverables, not the canonical App files. Files use portable relative paths and UTF-8 content. HTML, CSS, JavaScript and SVG remain standard source; bitmap/font assets may be embedded as data URLs. The entrypoint must reference an HTML file. Existing UI, diagram and blank documents retain their contracts.

New Web/Mobile model requests produce this HTML document by default. Existing node-UI edits preserve their existing representation. HTML edits modify files while preserving artifact identity and version lineage. Do not turn HTML into a node graph or maintain a second authoritative visual representation.

## Rendering and interaction

A shared renderer prepares the entrypoint and its local source dependencies for a sandboxed iframe and standalone HTML export. It must retain CSS Grid/Flex, SVG, responsive styles and ordinary client-side interaction. Local resource references must resolve, missing files must be reported, and local file navigation must stay within the App. Standard multi-file HTML/CSS/JS sources remain available in the ZIP. Unavailable build systems or npm dependencies must not be silently claimed as supported.

The Canvas hosts an App viewport with move/resize/zoom behavior. Editing the source and AI editing the App are supported; arbitrary DOM drag editing is outside this first delivery. Existing element editing stays available on legacy node artifacts. Generated code runs in an opaque-origin sandbox, separated from Canvas credentials; resource policy and parent messaging must preserve that boundary. Native HTML frames allow scripts and form events (`allow-scripts allow-forms`), while CSP `form-action 'none'` prevents network form submissions.

## Persistence and delivery

Extend the existing artifact revision, draft-save, Keep/history/restore, sharing, context/reference and desktop serialization paths to carry the HTML document without losing files. HTML exports and previews render the same source revision. ZIP exports contain the original source files and assets. Rendered PNG/PDF paths should render the HTML App, using the current browser renderer where applicable; legacy node/Office formats must remain correctly labeled and must not pretend HTML is an editable node document.

## Acceptance

1. Both supported generation providers request native HTML for new Web/Mobile Apps; diagram creation and legacy UI editing retain their formats.
2. A generated App uses real CSS layout, SVG/images and JavaScript interaction in the actual Canvas preview.
3. Save/Keep, reload, history and restore preserve exact entrypoint and source contents through durable persistence.
4. Source editing and a real model edit produce an updated App preview and durable revision.
5. Standalone HTML and ZIP downloads retain styling, assets and interactions when reopened; preview/export share source identity.
6. Desktop and mobile viewports are inspected visually. Browser errors, overflow and primary interactions are checked on the generated result.
7. Sandbox checks demonstrate generated content cannot read the parent document or its credentials. Local source files resolve without depending on developer workstation paths.
8. Run affected package checks, repository `pnpm verify`, PostgreSQL contracts and a real product generation/edit/reload/export flow. Record explicitly any unavailable external inference, browser or database dependency rather than replacing it with mock acceptance.

Current unrelated dirty changes are preserved. Deployment and production database changes are not part of this local implementation.

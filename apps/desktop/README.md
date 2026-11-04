# Desktop native artifact persistence

Poster and Scene use the same `ArtifactPlacementMutation` contract as the Web host. The renderer calls `canvasDesktop.artifacts.mutate({ sessionId, mutation })`; the main process derives project and actor identities from the active local session and verifies the caller is the application's top-level file renderer.

SQLite schema 4 adds project-scoped artifact/revision records, session-scoped placements and tombstones, Board revision counters, and mutation receipts. Create/save/fork/place/pin/update/remove/restore are supported. Saving changes only the selected placement; other placements retain their pins. A historical pin must be forked before editing. Restoring creates a new head retaining the source document exactly. Reusing an accepted mutation id returns its receipt; changing its request is rejected.

Domain resource admission finishes before `BEGIN IMMEDIATE`. The transaction then rechecks the session, placement/head CAS, resource authorization and exact bytes, and commits the immutable revision manifest, placement, authoritative snapshot and outbox together. No SQLite transaction crosses an `await`. Poster uploaded fonts are admitted by the actual text engine. The build copies its fixed WASM and notices to `dist/main/poster-text-runtime`; the trusted main composition supplies that directory and the core loader verifies module digests.

Ordinary session autosave overlays authoritative native placements and tombstones, so an older snapshot cannot revert a committed native pin or resurrect a removed placement. New native content cannot bypass the mutation API. `sessions.read` also refreshes head metadata shared across local sessions in the same project.

A snapshot cannot delete a frame while an active native placement still names it as parent. The save returns an explicit instruction to remove those placements first; it does not silently retain the frame or create dangling parent references.

The local resource library exposes `artifacts.list`, `listRevisions` and `getRevision`. Removing or archiving a placement's original session does not remove its retained revisions or project resources. Byte garbage collection is not enabled. Drafts remain placement-scoped with independent writer generation and checkpoint sequence fencing.

Scene-to-Poster conversion commits a real PNG as a Poster resource. The optional Poster `resourceOrigins` envelope preserves the fixed source Scene revision/hash, named saved camera, environment and render recipe. Main-process admission resolves that source within the local project and rejects substituted source revisions or render inputs. The PNG and origin remain available offline after restart, even after the Scene placement is removed or its head changes.

Native changes are **local only until cloud sync transports immutable revisions and bytes**. Their snapshot outbox records carry `requiresNativeArtifactTransport: true`. `pendingSync()` excludes these blocked records; `pendingSync({ includeBlocked: true })` returns them with `blockedReason`, and `pendingSyncCount()` still counts them. This is not a cloud-delivery acknowledgement.

Local model connections can create Scene quality objects with real textured GLB assets. The Canvas session is saved before inference; the main process compiles and stages bytes for that session, and native saving validates its actual upload receipts. Receipts cannot cross sessions and are excluded from workspace snapshots. Account-backed Desktop generation currently accepts native documents without media resources: its remote endpoint does not yet transfer generated asset bytes into local storage. A returned document containing such resources is explicitly rejected; use a local model connection for quality assets or generate them in the web Canvas.

Window close uses one request-id handshake. The preload awaits every registered workspace/editor flusher. A failed or timed-out flush cancels closing and keeps the window available for recovery; a late acknowledgement from a previous attempt cannot close it.

## Validation

Run the workspace's normal preparation first (`pnpm artifacts:prepare`), then:

```text
pnpm --filter @societas/desktop typecheck
pnpm --filter @societas/desktop lint
pnpm --filter @societas/desktop test
pnpm --filter @societas/desktop build
pnpm --filter @societas/desktop test:native-artifacts
```

The Electron smoke uses an isolated directory under `output/desktop-native-artifacts`, real preload/main IPC, copied WASM, actual font/GLB bytes, the native editor UI, offline mode, window-close flushing and full process restarts. It also converts a saved GLB Scene through the real UI into a 1600×1200 Poster PNG, then checks that its bytes and source metadata survive restart and removal of the Scene placement. It writes screenshots and a JSON report. It does not configure an account, send a message, or access production data. An installer or signed release is a separate validation step.

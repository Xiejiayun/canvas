# Web canvas history

The Web home currently synthesizes one session from the active workspace, and every new prompt writes to the default board. The user authorized fixing creation, listing and reopening, reviewing the complete change, and merging to main after validation.

## Behavior

- Each new Web canvas receives a durable UUID and its own board inside the existing project permission domain.
- Both home lists consume the same database catalog, newest modification first. The sidebar lists all records and Recent retains its six-card presentation.
- Opening a card loads that board; the URL records its ID so refresh reopens the same canvas. Failed or stale loads never substitute another board.
- Existing default-board content remains available as a legacy canvas. Its artifacts and revision history are not rewritten or deleted.
- Creation, edits, save, history restore, comments, presence, agent operations and workflows use the selected board. Shared project memory remains consistent across board pins.
- Desktop local sessions retain their existing storage workflow.

## Data and API

`canvas` stores tenant/project/canvas ID, title, intent, creator and creation time. The canvas ID equals the board ID. List timestamps and prototype counts come from the latest board snapshot. Creation and board initialization share a transaction; repeated identical IDs replay and conflicting reuse fails.

`GET /api/projects/:projectId/canvases` returns `{canvases}`. `POST` accepts `{canvasId,title,intent}` and returns `{canvas}`. Existing project workspace endpoints accept `?boardId=...`; omission retains the legacy board. Unknown or foreign boards return 404. Board-path endpoints resolve their board against the same catalog and project authorization.

Comments gain an optional board association; null denotes existing legacy comments. Existing migration checksums and legacy idempotency keys remain unchanged. New-board generation and organization keys include board scope.

## Verification and delivery

Cover database restart and isolation, creation replay/conflict, foreign-board rejection, legacy entry retention, cross-board comments/history/editing, and home list rendering/navigation. Exercise three canvases through the real browser, HTTP runtime and isolated PostgreSQL, including refresh and a backend restart. Run repository verification, PostgreSQL contracts, independent review, and PR CI before merging. Verify the remote main commit and automatic deployment result.

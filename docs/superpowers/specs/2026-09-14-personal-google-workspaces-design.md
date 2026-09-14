# Personal Google workspaces

The user selected an independent private canvas for each Google account. Any verified Google account may sign in when the public access policy is enabled. Google authentication and GitHub Copilot authorization remain separate.

## Identity and data ownership

- Google subjects resolve to stable Canvas actors. A durable, tenant-scoped directory assigns each actor one home project and board.
- First access creates an empty board, project context, and owner membership. Concurrent first access and restarts must return the same home.
- The first configured legacy owner retains the existing default project. Other accounts receive separate homes. Existing data is preserved.
- HTTP requests select a persisted project scope, then enforce its membership. Knowing another user's project, board, artifact, task, or revision identifier does not grant access.
- Account model credentials remain keyed by tenant and actor. A workspace owner is not automatically an owner of another person's project. An explicit existing membership/share continues to govern collaboration.

## Runtime and client

Reuse the existing project-scoped handlers with the selected project and board. Keep one shared database pool, account credential services, agent task worker, and projection relay. Project workflow/schedule/webhook workers retain their project scope and are supervised across existing and newly created homes. Shutdown must stop every started worker.

The browser obtains its personal project from `/api/workspace-access`; authenticated components and adapters are scoped to that actor and project. Desktop and development behavior remain compatible.

## Copilot

Google login does not create GitHub authorization. Each user connects their own GitHub account with Copilot access. All generation and editing resolve that actor's saved model connection; missing authorization must fail without using another person's credentials. Existing OAuth state binding, encrypted storage, explicit SDK credentials, and isolated runtime profiles remain.

The server decrypts these tokens to call Copilot as their owners. This design isolates application users; it does not make the server unable to act with a token it holds.

Existing AI workflow providers for List/Table, Research, Deep Research, Browser, Image and folder synthesis only support service credentials. They must reject personal-account AI requests explicitly until personal adapters exist. Manual data blocks and Diagram/Prototype generation through the account connection continue to work. Personal home owners cannot be removed or demoted; ordinary explicit collaborators retain normal membership management.

The shared outbox receipt stream projects board transactions separately for each board. Encoded board/task identifiers must be decoded exactly once before authorization; encoded path separators remain invalid.

## Deployment and acceptance

Public mode omits email/domain allowlists while retaining Google authentication, secure cookies, and existing owner configuration. Google Cloud must allow external users with the basic identity scopes. Deployment checks validate the selected public/restricted policy.

Acceptance includes real PostgreSQL concurrent provisioning and restart checks; A/B cross-project read/write/export/task rejection; actor-specific provider calls; client project routing; existing targeted regressions; and repository verification. Unit mocks are not evidence of live two-account Google/GitHub authorization. Production publication is reported separately from local implementation.

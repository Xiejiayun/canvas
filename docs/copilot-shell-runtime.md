# Copilot shell runtime

Canvas exposes `canvas_bash`, `canvas_read_bash`, `canvas_write_bash`, `canvas_stop_bash`, and `canvas_list_bash` through a disposable Linux container. Distinct custom names are intentional: SDK 1.0.13's direct invocation path can dispatch a native host tool ahead of an identically named override. Native host shell tools remain excluded. Build the trusted tools image on the machine that runs the product:

```sh
docker build -f Dockerfile.copilot-tools -t canvas-copilot-tools:1 .
pnpm exec tsx scripts/verify_copilot_shell_live.ts
```

The default local adapter requires a reachable Docker daemon. `CANVAS_COPILOT_SHELL_IMAGE` selects a prebuilt local image with Bash and Node.js; the supplied image also includes Python and ripgrep. Runtime requests never pull images and never fall back to the host shell. The trusted Product process may use a dedicated daemon, but it is never mounted into executable tool containers. Hosted Azure Container Apps instead selects the [Dynamic Sessions adapter](copilot-session-pool.md) through `CANVAS_COPILOT_SESSION_POOL_ENDPOINT`; that path requires no Docker daemon in Product and remains inactive until its pool is provisioned and configured.

Every generation gets an isolated container with no network, no host mounts, no injected credentials, no Linux capabilities, a read-only root filesystem, a non-root user, and CPU, memory, process, and temporary-storage limits. Abort and close remove the container. Missing Docker or the image produces a tool failure.

Pass a dedicated artifact workspace to `createCopilotShellTools`, separate from Copilot's runtime state, home directory, and credentials. Call its `beforeWorkspaceAccess()` before native file tools, validation, submission, and final artifact reads; this rejects access while a shell runs and synchronizes completed commands even if their output has not been read. Files are transferred as bounded JSON/base64 through Docker's standard streams. Only ordinary files are accepted: symlinks, hardlinks, special files, path traversal, unsupported names, more than 256 files, or more than 16 MiB are rejected. There is no archive extraction. Simultaneous edits detected during synchronization produce a conflict instead of silently overwriting either version.

One Bash command can run at a time. Async commands support stdin, output reads, stopping, and status listing; a command's environment does not carry over to subsequent commands. Output is bounded to the latest 64 KiB. Commands have a maximum five-minute execution limit, and remain attached to the generation. External downloads and package installation over the network are unavailable inside tool containers; dependencies belong in the trusted image.

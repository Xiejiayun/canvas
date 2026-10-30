# Canvas Desktop 0.1.0 for Windows

> Historical 0.1.0 acceptance record for the date and source below. Its artifact
> hashes, test results and signing status do not describe the current release.
> Current packaging instructions are in [Desktop for Windows](DESKTOP_WINDOWS.md);
> version and release orchestration are in the [README](../README.md#versions-and-deployment).

Built from desktop source commit `ea05005` and accepted on Windows x64 on
2026-08-14 with Electron 43.4.0.

## Artifacts

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| `Canvas-0.1.0-Windows-x64.exe` | 90,120,320 | `2B9882E55FCFC773D95AD70B1B7BB409DE20C813C1C970826B18C5C81DCF9136` |
| `Canvas-Setup-0.1.0-Windows-x64.exe` | 90,372,098 | `622DF05883FBD31C7C1D39F6EB805529FFF39BEF11E4A1248302CE90EBAFD323` |

`SHA256SUMS.txt` is emitted beside the release executables.

## Acceptance evidence

- Full `pnpm verify` passed on the final source commit: lint, typecheck, all
  workspace tests, and all builds.
- Portable EXE extracted to a temporary directory and opened a real `Canvas`
  main window. Both deliverables report product `Canvas` and file version `0.1.0`.
- The portable and NSIS bytes were hashed again after copying to the delivery
  directory and matched `SHA256SUMS.txt`.
- Local-session restart, close-time flush, schema migration, model discovery,
  Diagram generation, Web UI generation, Google loopback PKCE, native menus,
  and local capability gating were independently exercised.

## Signing status

Both executables are currently unsigned because no Windows code-signing
certificate is installed in this environment. Windows SmartScreen can therefore
warn on first launch. A production release should provide the certificate to
electron-builder and timestamp both artifacts; no application code change is
required.

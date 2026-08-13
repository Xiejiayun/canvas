# Canvas Desktop 0.1.0 for Windows

Built and accepted on Windows x64 on 2026-08-13 with Electron 43.4.0.

## Artifacts

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| `Canvas-0.1.0-Windows-x64.exe` | 90,116,193 | `A8B0F4F64582C40D1969227460EF46A9C89C03A3F06F87540CE8F9F89F93D43B` |
| `Canvas-Setup-0.1.0-Windows-x64.exe` | 90,367,962 | `DBA09F0DD2D4C6B9AED2DD7243B0CBFF0B20FA3D1CD4FC16FC0564FC96D6A19C` |

`SHA256SUMS.txt` is emitted beside the release executables.

## Acceptance evidence

- Full `pnpm verify` passed: lint, typecheck, all workspace tests, and all builds.
- Packaged runtime opened with `app.isPackaged=true`, product name `Canvas`,
  version `0.1.0`, and no renderer errors.
- Portable EXE extracted to a temporary directory and opened a real `Canvas`
  main window.
- NSIS installer completed silently with exit code 0, installed `Canvas.exe` and
  its uninstaller, the installed runtime passed an Electron launch smoke test,
  and silent uninstall completed with exit code 0 and removed the install tree.
- Local-session restart, close-time flush, schema migration, model discovery,
  Diagram generation, Web UI generation, Google loopback PKCE, native menus,
  and local capability gating were independently exercised.

## Signing status

Both executables are currently unsigned because no Windows code-signing
certificate is installed in this environment. Windows SmartScreen can therefore
warn on first launch. A production release should provide the certificate to
electron-builder and timestamp both artifacts; no application code change is
required.

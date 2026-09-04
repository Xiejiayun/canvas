# Canvas Desktop for Mac

## Product contract

The Mac client uses the same React editor, local SQLite session schema, encrypted
model profiles, Google PKCE identity, and sync outbox as Windows. Platform-specific
code is limited to native menus, lifecycle behavior, icons, packaging, signing,
and notarization.

Mac keeps the application alive after the last window closes, recreates a window
from the Dock, uses the canonical application menu for Settings, Account, Hide,
Services, and Quit, and maps shortcuts through `CommandOrControl` so Windows and
Mac preserve the same interaction contract.

Secrets use Electron `safeStorage`: Windows DPAPI on Windows and Keychain on Mac.
Google login remains system-browser Authorization Code + PKCE with a random
loopback callback and no embedded client secret.

Managed releases may supply the public Desktop OAuth client ID through
`CANVAS_GOOGLE_CLIENT_ID` at build time. The macOS release workflow reads the
repository variable of that name; users can still replace it from the Account
dialog. A Google client secret is never compiled into the application.

## Mac milestones

1. Native macOS menu, lifecycle behavior, ICNS icon, and Windows regression tests.
2. Universal DMG/ZIP packaging configuration, version gates, checksums, and a
   macOS release workflow.
3. Real macOS runner packaging, application/DMG smoke inspection, artifact
   download, and delivery.

Each milestone is verified, committed independently, and pushed to `main`.

## Local packaging

Run the universal macOS package build on a Mac from the repository root:

```bash
pnpm desktop:package:macos
```

The command builds the shared product and emits universal DMG and ZIP artifacts
under `apps/desktop/release/`, named
`Canvas-<version>-macOS-universal.<ext>`.

The macOS release workflow also launches the packaged application and verifies
the native menu, close-without-quit behavior, zero-window application recovery,
Settings and Account routing, and a clean application quit.

## First-release signing status

The first release uses ad-hoc application signing (`identity: "-"`). Hardened
Runtime, notarization, and DMG signing are intentionally disabled until Apple
Developer ID credentials and notarization secrets are available.

Because the artifacts are not notarized, Gatekeeper can block or warn when a
downloaded build is opened on another Mac. This package is suitable for local
validation and controlled distribution, but it is not a production-trusted
public macOS release. Users must explicitly approve the application in macOS
Privacy & Security or use the Finder **Open** confirmation flow where policy
allows it.
Set `CANVAS_ACCOUNT_ORIGIN` to the HTTPS Product origin for account-saved model
connections. Local model connections continue to work when it is unset.

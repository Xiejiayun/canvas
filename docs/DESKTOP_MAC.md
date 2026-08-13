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

## Mac milestones

1. Native macOS menu, lifecycle behavior, ICNS icon, and Windows regression tests.
2. Universal DMG/ZIP packaging configuration, version gates, checksums, and a
   macOS release workflow.
3. Real macOS runner packaging, application/DMG smoke inspection, artifact
   download, and delivery.

Each milestone is verified, committed independently, and pushed to `main`.

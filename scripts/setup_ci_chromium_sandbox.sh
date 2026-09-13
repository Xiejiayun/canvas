#!/usr/bin/env bash
set -euo pipefail

# Ubuntu 24.04 restricts unprivileged user namespaces to AppArmor profiles.
# Allow only the installed Playwright browsers to create their Chromium sandbox.
browser_cache="${PLAYWRIGHT_BROWSERS_PATH:-${HOME}/.cache/ms-playwright}"
shopt -s nullglob
browsers=(
  "$browser_cache"/chromium-*/chrome-linux*/chrome
  "$browser_cache"/chromium_headless_shell-*/chrome-headless-shell-linux*/chrome-headless-shell
)
if (( ${#browsers[@]} == 0 )); then
  echo "Install Playwright Chromium before configuring its AppArmor profiles." >&2
  exit 1
fi

{
  printf 'abi <abi/4.0>,\ninclude <tunables/global>\n\n'
  for index in "${!browsers[@]}"; do
    printf 'profile canvas-playwright-%s "%s" flags=(unconfined) {\n  userns,\n}\n' \
      "$index" "${browsers[$index]}"
  done
} | sudo tee /etc/apparmor.d/canvas-playwright >/dev/null
sudo apparmor_parser --replace /etc/apparmor.d/canvas-playwright

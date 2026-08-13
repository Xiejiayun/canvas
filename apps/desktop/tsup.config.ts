import { defineConfig } from "tsup";

import { validateGoogleClientId } from "./src/main/desktop-account-store";

const configuredGoogleClientId = process.env["CANVAS_GOOGLE_CLIENT_ID"]?.trim() ?? "";
const embeddedGoogleClientId = configuredGoogleClientId === "" ? "" : validateGoogleClientId(configuredGoogleClientId);

export default defineConfig([
  {
    entry: { "main/index": "src/main/index.ts" },
    define: { CANVAS_GOOGLE_CLIENT_ID: JSON.stringify(embeddedGoogleClientId) },
    external: ["electron", "node:sqlite"],
    format: ["esm"],
    noExternal: [/^@societas\//],
    outDir: "dist",
    platform: "node",
    sourcemap: true,
    target: "node24",
  },
  {
    entry: { "preload/index": "src/preload/index.ts" },
    external: ["electron"],
    format: ["cjs"],
    outDir: "dist",
    platform: "node",
    sourcemap: true,
    target: "node24",
  },
]);

import { defineConfig } from "tsup";

import { validateGoogleClientId } from "./src/main/desktop-account-store";
import { normalizeCanvasAccountOrigin } from "./src/main/account-model-client";

const configuredGoogleClientId = process.env["CANVAS_GOOGLE_CLIENT_ID"]?.trim() ?? "";
const embeddedGoogleClientId = configuredGoogleClientId === "" ? "" : validateGoogleClientId(configuredGoogleClientId);
const configuredAccountOrigin = process.env["CANVAS_ACCOUNT_ORIGIN"]?.trim() ?? "";
const embeddedAccountOrigin = configuredAccountOrigin === "" ? "" : normalizeCanvasAccountOrigin(configuredAccountOrigin);

export default defineConfig([
  {
    entry: { "main/index": "src/main/index.ts" },
    define: {
      CANVAS_GOOGLE_CLIENT_ID: JSON.stringify(embeddedGoogleClientId),
      CANVAS_ACCOUNT_ORIGIN: JSON.stringify(embeddedAccountOrigin),
    },
    external: ["electron", "node:sqlite", "undici"],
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

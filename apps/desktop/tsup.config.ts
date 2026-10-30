import { defineConfig } from "tsup";
import { cpSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import { normalizeCanvasAccountOrigin, validateGoogleClientId } from "./src/main/desktop-account-config";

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
    // Bundled CommonJS parsers still load Node builtins (for example postcss/path).
    banner: { js: 'import { createRequire as createBundledRequire } from "node:module"; const require = createBundledRequire(import.meta.url);' },
    noExternal: [/^@societas\//],
    outDir: "dist",
    platform: "node",
    sourcemap: true,
    target: "node24",
    onSuccess: async () => {
      // Electron bundles workspace modules, so retain their fixed admission WASM explicitly.
      const source = dirname(createRequire(import.meta.url).resolve("@societas/poster-core/assets/text-runtime/manifest.json"));
      cpSync(source, resolve("dist/main/poster-text-runtime"), { recursive: true });
    },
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

import { defineConfig } from "tsup";

export default defineConfig([
  {
    entry: { "main/index": "src/main/index.ts" },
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

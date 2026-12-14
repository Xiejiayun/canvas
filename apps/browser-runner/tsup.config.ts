import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: 'src/index.ts', 'native-smoke': 'scripts/native-smoke.ts', offline: 'src/offline.ts' },
  format: ["esm"],
  platform: "node",
  target: "node24",
  outDir: "dist",
  clean: true,
  banner: { js: 'import { createRequire as createBundledRequire } from "node:module"; const require = createBundledRequire(import.meta.url);' },
  noExternal: [/^@societas\//],
});

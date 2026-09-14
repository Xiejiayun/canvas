import { defineConfig } from "tsup";

export default defineConfig({
  // Keep package-owned runtimes and CommonJS dependencies out of the ESM bundle.
  external: ["pg", "@github/copilot-sdk", "undici"],
  // Bundled CommonJS parsers still need Node built-ins when the entry is ESM.
  banner: {
    js: 'import { createRequire as createServerRequire } from "node:module";\nconst require = createServerRequire(import.meta.url);',
  },
  noExternal: [/^@societas\//u],
});

import { defineConfig } from "tsup";

export default defineConfig({
  // Keep package-owned runtimes and CommonJS dependencies out of the ESM bundle.
  external: ["pg", "@github/copilot-sdk", "undici"],
  noExternal: [/^@societas\//u],
});

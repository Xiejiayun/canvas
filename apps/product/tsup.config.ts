import { defineConfig } from "tsup";

export default defineConfig({
  // The SDK resolves its platform runtime relative to its installed package.
  external: ["pg", "@github/copilot-sdk"],
  noExternal: [/^@societas\//u],
});

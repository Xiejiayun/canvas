import { defineConfig } from "tsup";

export default defineConfig({
  external: ["pg"],
  noExternal: [/^@societas\//u],
});

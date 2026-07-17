import { defineConfig } from "tsup";

export default defineConfig({
  external: ["pg"],
  noExternal: ["@societas/product-runtime"],
});

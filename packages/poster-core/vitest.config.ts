import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: { alias: {
    "@unidocs/doctype-poster": fileURLToPath(new URL("./src/index.ts", import.meta.url)),
    "@societas/blob-store-contracts": fileURLToPath(new URL("../blob-store-contracts/src/index.ts", import.meta.url)),
  } },
  test: { include: ["test/**/*.test.ts"], maxWorkers: 2 },
});

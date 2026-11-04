import { defineConfig } from "vitest/config";

export default defineConfig({
  // Match upstream's CPU-bound geometry pool while pnpm runs other packages.
  test: { include: ["test/**/*.test.ts"], environment: "node", maxWorkers: 2 },
});

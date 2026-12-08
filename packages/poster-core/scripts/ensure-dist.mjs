import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const required = [
  "../dist/index.js",
  "../dist/index.d.ts",
  "../dist/node.js",
  "../dist/node.d.ts",
  "../dist/domain/index.js",
  "../dist/domain/index.d.ts",
  "../dist/text-layout/index.js",
  "../dist/text-layout/index.d.ts",
];

if (required.some(rel => !existsSync(fileURLToPath(new URL(rel, import.meta.url))))) {
  await import("./build.mjs");
}

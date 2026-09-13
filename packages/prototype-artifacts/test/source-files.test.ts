import assert from "node:assert/strict";
import test from "node:test";
import { validateGeneratedSourceFiles } from "../src/index.js";

test("generated source files remain portable and bounded before persistence or download", () => {
  validateGeneratedSourceFiles([{ path: "src/main.ts", content: "export const label = '架构';" }, { path: "README.md", content: "" }]);
  for (const path of ["../secret", "/tmp/file", "C:/file", "a\\b", "a//b", "a/./b", "CON.txt", "file. ", "a?.js"]) assert.throws(() => validateGeneratedSourceFiles([{ path, content: "text" }]), /relative file path/);
  assert.throws(() => validateGeneratedSourceFiles([{ path: "A.txt", content: "1" }, { path: "a.txt", content: "2" }]), /unique/);
  assert.throws(() => validateGeneratedSourceFiles([{ path: "big.txt", content: "中".repeat(200_000) }]), /512 KiB/);
  assert.throws(() => validateGeneratedSourceFiles([{ path: "secret.txt", content: "a\0b" }]), /NUL/);
});

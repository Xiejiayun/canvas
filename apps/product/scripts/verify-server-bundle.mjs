import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import console from "node:console";
import { resolve } from "node:path";
import process from "node:process";

// Load the actual deployment entry without credentials or opening a database connection.
// Reaching the deliberate configuration rejection proves all startup imports can execute.
const systemRoot = process.env["SystemRoot"] ?? process.env["SYSTEMROOT"];
const result = spawnSync(process.execPath, [resolve(process.argv[2] ?? "dist/server/index.js")], {
  encoding: "utf8",
  env: { NODE_ENV: "bundle-smoke", ...(systemRoot === undefined ? {} : { SystemRoot: systemRoot }) },
  timeout: 30_000,
  windowsHide: true,
});
const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
assert.equal(result.error, undefined, `Built server could not launch: ${result.error?.message ?? output}`);
assert.equal(result.signal, null, `Built server did not exit: ${output}`);
assert.equal(result.status, 1, `Built server did not reject the smoke configuration: ${output}`);
assert.match(output, /ProductRuntime config: NODE_ENV is unsupported/u, `Built server failed before configuration validation: ${output}`);
console.log("Built product server imports and configuration validation passed.");

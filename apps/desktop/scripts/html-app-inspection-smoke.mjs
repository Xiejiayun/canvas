import assert from "node:assert/strict";
import console from "node:console";
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const output = resolve(process.argv[2] ?? join(root, "output/desktop-html-inspection"));
const require = createRequire(join(root, "apps/desktop/package.json"));
const { build: bundle } = createRequire(require.resolve("tsup"))("esbuild");
await mkdir(output, { recursive: true });
await mkdir(join(output, "electron-user-data"), { recursive: true });
await writeFile(join(output, "steps.log"), "");
await writeFile(join(output, "result.json"), JSON.stringify({ status: "running" }));
const entry = join(output, "inspection-main.cjs");
await bundle({ entryPoints: [join(root, "apps/desktop/scripts/html-app-inspection-smoke-main.ts")], outfile: entry, bundle: true, platform: "node", target: "node24", format: "cjs", external: ["electron"], logLevel: "silent" });
const executable = require("electron");
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
const status = await new Promise((resolveExit, reject) => {
  const child = spawn(executable, [entry, output], { env, windowsHide: true, stdio: "inherit" });
  child.once("error", reject); child.once("exit", code => resolveExit(code));
});
const report = JSON.parse(await readFile(join(output, "result.json"), "utf8"));
if (status !== 0 && report.status === "running") await writeFile(join(output, "result.json"), JSON.stringify({ status: "failed", exitCode: status, error: "Electron exited before completing inspection." }, null, 2));
assert.equal(status, 0, "Native Electron inspection smoke must succeed");
console.log(JSON.stringify(report, null, 2));

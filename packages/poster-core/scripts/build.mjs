import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "tsup";

const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const typecheck = config => execFileSync(process.execPath, [
  require.resolve("typescript/bin/tsc"), "--noEmit", "-p", config,
], { cwd: root, stdio: "inherit" });

// Explicit build, test and typecheck entry points work without an existing dist.
// Domain and facade are genuine compilation units, not a skipLibCheck workaround.
await import("./verify-source.mjs");
typecheck("tsconfig.upstream.json");
await build({
  entry: {
    "domain/index": fileURLToPath(new URL("../src/domain.ts", import.meta.url)),
    "text-layout/index": fileURLToPath(new URL("../src/upstream/text-layout/index.ts", import.meta.url)),
  },
  outDir: fileURLToPath(new URL("../dist/", import.meta.url)),
  tsconfig: fileURLToPath(new URL("../tsconfig.upstream.json", import.meta.url)),
  format: ["esm"], target: "es2023", platform: "neutral", dts: true,
  splitting: true, sourcemap: true, clean: false,
});

// Only this compilation unit inherits Canvas strict + noUncheckedIndexedAccess.
// Its private import resolves exclusively to the domain's generated declarations.
typecheck("tsconfig.json");
await build({
  entry: {
    index: fileURLToPath(new URL("../src/index.ts", import.meta.url)),
    node: fileURLToPath(new URL("../src/node.ts", import.meta.url)),
  },
  outDir: fileURLToPath(new URL("../dist/", import.meta.url)),
  tsconfig: fileURLToPath(new URL("../tsconfig.json", import.meta.url)),
  format: ["esm"], target: "es2023", platform: "neutral", dts: true,
  external: ["#poster-domain", "@societas/blob-store-contracts", "@societas/poster-core/text-layout"],
  sourcemap: true, clean: false,
});

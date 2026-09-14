import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("authored CSS source-map annotations never consult the host filesystem", () => {
  // Install the filesystem probe before PostCSS captures its CommonJS fs imports.
  // The nonexistent sentinel is never read; it makes the forbidden lookup observable.
  const script = `
    import { createRequire } from 'node:module';
    const require = createRequire(import.meta.url);
    const fs = require('node:fs');
    const exists = fs.existsSync, lookups = [];
    fs.existsSync = function(path) {
      if (String(path).endsWith('__canvas_source_map_guard__.map')) { lookups.push(String(path)); return false; }
      return exists.call(this, path);
    };
    const { prepareHtmlSources } = await import(${JSON.stringify(new URL("../src/html-sources.ts", import.meta.url).href)});
    const prepared = prepareHtmlSources({
      schemaVersion: 1, kind: 'html', prototypeId: 'source-map-test', name: 'Isolated styles', preset: 'web',
      defaultViewport: { width: 1280, height: 800 }, entrypoint: 'index.html', createdAt: '2026-09-14', updatedAt: '2026-09-14',
      files: [
        { path: 'index.html', content: '<!doctype html><html><head><link rel="stylesheet" href="styles/app.css"></head><body>Isolated</body></html>' },
        { path: 'styles/app.css', content: 'body {color: red} /*# sourceMappingURL=../../__canvas_source_map_guard__.map */' }
      ]
    });
    console.log(JSON.stringify({ lookups, stylesheetPrepared: prepared.resources['styles/app.css'].url.includes('color') }));
  `;
  const result = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), "--input-type=module", "--eval", script], {
    encoding: "utf8", timeout: 30_000, windowsHide: true,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { lookups: [], stylesheetPrepared: true });
});

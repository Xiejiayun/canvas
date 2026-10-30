// Reproduce the pinned import without reading the upstream working tree.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = process.argv[2];
if (!source) throw new Error('Pass the upstream Git repository path');
const revision = '8627c60533f3f093eb3e5f4409a0fa9f902db9ac';
const prefix = 'packages/view-poster/src/';
const excluded = new Set(['interactive.ts', 'thumbnail.ts', 'view.tsx', 'agent-handoff.ts', 'merge-codec.ts', 'merge-controller.ts', 'merge-host.ts', 'merge-panel.tsx', 'merge-panel.css', 'brotli.d.ts', 'builtin-font-transport.json']);
const paths = execFileSync('git', ['-C', source, 'ls-tree', '-r', '--name-only', revision, prefix], { encoding: 'utf8' }).trim().split('\n');
const files = [];
for (const path of paths) {
  const name = path.slice(prefix.length);
  if (excluded.has(name)) continue;
  const raw = execFileSync('git', ['-C', source, 'show', `${revision}:${path}`], { maxBuffer: 8 * 1024 * 1024 });
  let text = raw.toString('utf8').replaceAll('@unidocs/doctype-poster', '@societas/poster-core').replaceAll("from '@unidocs/view-client'", "from './host.js'").replaceAll('baseVersionIdx', 'baseRevisionId');
  if (name.endsWith('.css')) {
    const imports = text.match(/^@import[^;]+;/gm) ?? [];
    text = text.replace(/^@import[^;]+;/gm, '').replaceAll(':root', ':scope').replace(/(?<![\w-])(?:html|body)(?![\w-])/g, ':scope');
    text = `${imports.join('\n')}\n@scope (.canvas-poster-editor) {\n${text}\n}\n`;
  }
  mkdirSync(resolve(root, 'src'), { recursive: true });
  writeFileSync(resolve(root, 'src', name), text);
  files.push({ sourcePath: path, path: `src/${name}`, sourceSha256: createHash('sha256').update(raw).digest('hex') });
}
mkdirSync(resolve(root, 'provenance'), { recursive: true });
writeFileSync(resolve(root, 'provenance/source-manifest.json'), JSON.stringify({ repository: 'https://github.com/Xiejiayun/poster.git', revision, excluded: [...excluded], files }, null, 2) + '\n');
console.log(`Extracted ${files.length} pinned files`);

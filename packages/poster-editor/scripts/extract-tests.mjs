import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), source = process.argv[2];
if (!source) throw new Error('Pass the upstream Git repository path');
const path = resolve(root, 'provenance/source-manifest.json'), manifest = JSON.parse(readFileSync(path));
const names = ['geometry', 'editor-actions', 'design-actions', 'bulk-create', 'editable-components', 'editor-widgets', 'm4-editing', 'm5-print-settings', 'm5-pdf-budget', 'm5-pdf-writer', 'svg-archive', 'template-catalog', 'viewport-camera', 'page-preview-cache', 'resize-plan'];
mkdirSync(resolve(root, 'test'), {recursive: true});
for (const name of names) {
  const sourcePath = `tests/view/${name}.test.ts`, raw = execFileSync('git', ['-C', source, 'show', `${manifest.revision}:${sourcePath}`]);
  let text = raw.toString('utf8').replace(/import type \{([^}]+)\} from '..\/..\/packages\/doctype-poster\/src\/model-v3.js';/g, (_, names) => `import type {${names.split(',').map(name => {const trimmed = name.trim(); return ` Legacy${trimmed} as ${trimmed}`;}).join(',')} } from '@societas/poster-core';`)
    .replaceAll('../../packages/doctype-poster/src/index.js', '@societas/poster-core')
    .replaceAll('../../packages/doctype-poster/src/text-compositions.js', '@societas/poster-core')
    .replaceAll('@unidocs/doctype-poster', '@societas/poster-core')
    .replaceAll('../../packages/view-poster/src/', '../src/')
    .replace(/baseVersionIdx: (\d+)/g, (_, value) => `baseRevisionId: 'revision-${value}'`);
  writeFileSync(resolve(root, `test/${name}.test.ts`), text);
  manifest.files.push({sourcePath, path: `test/${name}.test.ts`, sourceSha256: createHash('sha256').update(raw).digest('hex')});
}
writeFileSync(path, JSON.stringify(manifest, null, 2) + '\n');
console.log(`Imported ${names.length} upstream regression suites`);

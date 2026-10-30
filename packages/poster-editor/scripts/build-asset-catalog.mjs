import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILTIN_FONTS, BUILTIN_FONT_ASSETS } from '../../poster-core/dist/domain/index.js';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(process.argv[2] ? resolve(process.argv[2], 'package.json') : import.meta.url);
const fontkit = require('fontkit');
const assets = resolve(root, '../poster-core/assets');
const photos = JSON.parse(readFileSync(resolve(assets, 'photos/manifest.json')));
const runtime = JSON.parse(readFileSync(resolve(assets, 'text-runtime/manifest.json')));
const coverage = {}, identities = [];
for (const [id, asset] of Object.entries(BUILTIN_FONT_ASSETS)) {
  const bytes = readFileSync(resolve(assets, 'fonts', asset.file));
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== BUILTIN_FONTS[id].digest) throw new Error(`Font integrity mismatch: ${id}`);
  coverage[digest] ??= fontkit.create(bytes).characterSet;
  identities.push({ id, file: asset.file, byteLength: bytes.length, sha256: digest });
}
writeFileSync(resolve(root, 'src/builtin-font-coverage.json'), JSON.stringify(coverage) + '\n');
writeFileSync(resolve(root, 'provenance/font-coverage.json'), JSON.stringify({ generator: 'fontkit@2.0.4', fonts: identities }, null, 2) + '\n');
const urls = new Map(), declarations = [];
const assetUrl = file => {
  if (!urls.has(file)) { const variable = `asset${urls.size}`; urls.set(file, variable); declarations.push(`import ${variable} from '@societas/poster-core/assets/${file}?url';`); }
  return urls.get(file);
};
const fontRows = identities.map(record => `${JSON.stringify(record.id)}: {url: ${assetUrl(`fonts/${record.file}`)}, byteLength: ${record.byteLength}, sha256: '${record.sha256}'}`);
const photoRows = photos.map(record => `${JSON.stringify(record.id)}: {url: ${assetUrl(`photos/${record.file}`)}, byteLength: ${record.byteLength}, sha256: '${record.sha256}'}`);
const runtimeRows = runtime.modules.map(record => `${JSON.stringify(record.id)}: {url: ${assetUrl(`text-runtime/${record.file}`)}, byteLength: ${record.byteLength}, sha256: '${record.sha256}'}`);
writeFileSync(resolve(root, 'src/builtin-asset-urls.ts'), `// Generated from verified poster-core assets by build-asset-catalog.mjs.\n${declarations.join('\n')}\nexport const fontAssets = {${fontRows.join(',\n')}};\nexport const photoAssets = {${photoRows.join(',\n')}};\nexport const runtimeAssets = {${runtimeRows.join(',\n')}};\n`);
console.log(`Verified ${identities.length} font identities and emitted static asset catalog`);

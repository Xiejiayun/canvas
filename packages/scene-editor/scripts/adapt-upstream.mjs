import {readFileSync, writeFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (JSON.parse(readFileSync(resolve(root, 'provenance/source-manifest.json'), 'utf8')).revision !== 'a01b663a4083b8d2de67855de0c3e7cfb3182dc7') throw new Error('Initial v1 extraction only; preserve the reviewed current Canvas adapters');
const write = (path, text) => writeFileSync(resolve(root, path), text);
for (const path of ['src/viewport.ts', 'src/object-tree.tsx', 'src/editor.tsx', 'src/comment-layer.tsx', 'test/object-tree.test.ts', 'test/viewport.test.ts', 'test/glb-fixtures.ts']) {
  let text = readFileSync(resolve(root, `provenance/upstream/${path}.source`), 'utf8');
  text = text.replaceAll('@unidocs/doctype-scene', '@societas/scene-core').replaceAll("from './archive.js'", "from '@societas/scene-core'")
    .replaceAll('../../packages/view-scene/src/', '../src/').replaceAll("'../glb-fixtures.js'", "'./glb-fixtures.js'").replaceAll("'../fixtures/", "'./fixtures/");
  if (path === 'src/editor.tsx') {
    text = text.replace('useEffect, useLayoutEffect', 'useId, useEffect, useLayoutEffect')
      .replace("import type { ViewSetMarkersRequest } from '@unidocs/protocol-platform';", "import type { SceneMarker } from './host.js';")
      .replaceAll("ViewSetMarkersRequest['markers']", 'SceneMarker[]').replaceAll('baseVersionIdx', 'baseRevisionId')
      .replaceAll('state.remote.context.viewVersion?.versionIdx', 'state.remote.context.revisionId')
      .replace('const state = useSyncExternalStore', 'const objectsId = useId(), propertiesId = useId();\n  const state = useSyncExternalStore')
      .replaceAll('id="scene-objects"', 'id={objectsId}').replaceAll('aria-controls="scene-objects"', 'aria-controls={objectsId}')
      .replaceAll('id="scene-properties"', 'id={propertiesId}').replaceAll('aria-controls="scene-properties"', 'aria-controls={propertiesId}')
      .replace('if (event.isComposing) return;', 'if (event.isComposing || !session.host.ownsKeyboard(event)) return;')
      .replace("window.addEventListener('keydown', keydown); return () => window.removeEventListener('keydown', keydown);", "const root = session.host.eventRoot(); if (!root) return; root.addEventListener('keydown', keydown); return () => root.removeEventListener('keydown', keydown);")
      .replace('if (event.key === \'Enter\')', "if (event.key === 'Enter' && !event.nativeEvent.isComposing)")
      .replace('state.readOnly || state.saving', 'state.readOnly || state.saving || state.restoring')
      .replace('error(error) { session.report(error); },', 'error(error) { session.report(error); },\n        gesture(active) { session.pendingInput = active; },')
      .replace('state.draft.baseRevisionId', 'state.draft.baseRevisionId')
      .replace('onClick={() => session.dismissDraft()}>暂不恢复', 'onClick={() => run(() => session.downloadOriginalDraft())}>下载原始草稿');
    const start = text.indexOf('  // The media query measures'), end = text.indexOf('  useEffect(() => {\n    if (compact && compactPanel)', start);
    if (start < 0 || end < 0) throw new Error('Responsive source marker changed');
    text = text.slice(0, start) + `  // A Placement may be narrow while the Canvas window is wide.
  useEffect(() => {
    const root = session.host.eventRoot(); if (!root) return;
    const observer = new ResizeObserver(entries => {setCompact((entries[0]?.contentRect.width ?? root.clientWidth) <= 760);});
    observer.observe(root); return () => observer.disconnect();
  }, [session]);
` + text.slice(end);
    text = text.replace("useState(() => window.matchMedia('(max-width: 760px)').matches)", 'useState(false)');
  }
  if (path === 'src/comment-layer.tsx') {
    text = text.replace('SCENE_CONTRACT_IDX, SCENE_NODE_LOCATION, ', '')
      .replace("import type { ViewSetMarkersRequest } from '@unidocs/protocol-platform';", "import type { SceneMarker } from './host.js';")
      .replaceAll("ViewSetMarkersRequest['markers']", 'SceneMarker[]');
    const start = text.indexOf('  const supported = useMemo('), end = text.indexOf('  useLayoutEffect', start);
    text = text.slice(0, start) + `  const supported = useMemo(() => markers.filter(marker => marker.revisionId === session.state.baseRevisionId).map(marker => ({marker, nodeId: marker.nodeId})), [markers, session.state.baseRevisionId]);
` + text.slice(end);
    text = text.replaceAll('`${marker.threadId}-${marker.commentIdx}`', 'marker.id').replaceAll('marker.threadId', 'marker.id')
      .replaceAll('session.host.selectThread({ threadId: marker.id })', 'session.host.selectMarker(marker.id)');
  }
  if (path === 'src/viewport.ts') text = text.replace('  ready?(): void;', '  ready?(): void;\n  gesture?(active: boolean): void;')
    .replace('this.dragging = !!event.value;', 'this.dragging = !!event.value; this.callbacks.gesture?.(this.dragging);');
  write(path, text);
}
let css = readFileSync(resolve(root, 'provenance/upstream/src/styles.css.source'), 'utf8');
css = css.replace(':root {', ':scope {').replace('  /* UniDocs tenant portal tokens; the iframe cannot inherit host styles. */', '  /* Scoped Scene tokens for the Canvas editor container. */')
  .replace('html, body, #root', ':scope').replaceAll('@media (max-width:', '@container scene-editor (max-width:');
write('src/styles.css', '@scope (.canvas-scene-editor) {\n' + css + '\n}\n');

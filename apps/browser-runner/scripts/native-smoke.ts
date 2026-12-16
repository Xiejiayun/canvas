import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { PDFDocument } from 'pdf-lib';
import { parseNativeRenderResponse, type NativeRenderRequest } from '@societas/browser-protocol';
import { parseNativeExportSelection } from '@societas/editable-artifact-contracts/native-exports';
import { createNativeRenderer, NativeRendererError, nativeEngine, nativeRendererVersion, type NativeEngine } from '../src/native-renderer.js';
import { digest, digestJson, nativeRequest, posterWithFont, sceneWithGlb } from './native-smoke-fixtures.js';

async function nativeProcesses(owner: number, engine: NativeEngine, contentOnly = false): Promise<string[]> {
  const found: string[] = [], parents = new Map<string, string>();
  for (const pid of await readdir('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    try { const [cmd, status] = await Promise.all([readFile(`/proc/${pid}/cmdline`, 'utf8'), readFile(`/proc/${pid}/status`, 'utf8')]);
      parents.set(pid, /^PPid:\s+(\d+)$/m.exec(status)?.[1] ?? '0');
      const name = /^Name:\s+(.+)$/m.exec(status)?.[1] ?? '';
      if (engine === 'chromium' ? /chrome|chromium/.test(cmd) && cmd.includes('--type=renderer')
        : contentOnly ? name === 'Web Content' || name.startsWith('Isolated Web Co')
          : /firefox|forkserver|Web Content|Isolated Web Co|Socket Process|RDD Process|Utility Process|WebExtensions|Privileged Cont/.test(name) || (name === 'Xvfb' && cmd.includes('canvas-firefox-render-'))) found.push(pid); }
    catch (error) { const code = (error as NodeJS.ErrnoException).code; if (code !== 'ENOENT' && code !== 'ESRCH') throw error; }
  }
  return found.filter(pid => { const seen = new Set<string>(); let current: string | undefined = pid;
    while (current && !seen.has(current)) { if (current === String(owner)) return true; seen.add(current); current = parents.get(current); } return false; });
}
async function idleRenderers(owner: number, engine: NativeEngine, observed: string[] = []): Promise<void> {
  const remaining = async () => [...new Set([...(await nativeProcesses(owner, engine)), ...(await Promise.all(observed.map(async pid => await readFile(`/proc/${pid}/status`).then(() => pid, (error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT' || error.code === 'ESRCH') return ''; throw error; })))).filter(Boolean)])];
  for (let attempt = 0; attempt < 250; attempt++) { if (!(await remaining()).length) return; await delay(20); }
  assert.deepEqual(await remaining(), [], 'Native exports must release all renderer and private display processes.');
}

/** Invoked by the existing hash-bound image gate; any failed assertion fails release. */
export async function verifyPackagedNativeRenderer(options: { baseUrl: string; token: string; tripwireUrl: string; servicePid: number; engine?: NativeEngine; requireLinuxSandbox?: boolean }) {
  const linux = process.platform === 'linux';
  const engine = options.engine ?? nativeEngine(process.env['BROWSER_RUNNER_NATIVE_ENGINE']);
  if (options.requireLinuxSandbox !== false) { assert.ok(linux, 'Packaged native smoke requires Linux.'); assert.notEqual(process.getuid?.(), 0, 'Native browsers must run as nonroot.'); }
  assert.ok(Number.isSafeInteger(options.servicePid) && options.servicePid > 0);
  const headers = { authorization: `Bearer ${options.token}`, 'content-type': 'application/json' };
  const post = async (input: NativeRenderRequest, signal: AbortSignal = AbortSignal.timeout(65_000)) => {
    const response = await fetch(`${options.baseUrl}/v1/native-renders`, { method: 'POST', headers, body: JSON.stringify(input), signal });
    const body = await response.json(); assert.equal(response.status, 200, JSON.stringify(body));
    const result = parseNativeRenderResponse(body), bytes = Buffer.from(result.base64, 'base64');
    assert.equal(result.renderId, input.renderId); assert.equal(result.sourceContentHash, input.sourceContentHash);
    assert.equal(result.resourceManifestHash, input.resourceManifestHash); assert.equal(result.optionsHash, input.optionsHash);
    assert.equal(result.sha256, digest(bytes)); assert.equal(result.bytes, bytes.length);
    assert.equal(result.rendererVersion, nativeRendererVersion(engine));
    return { result, bytes };
  };
  const poster = await posterWithFont(), pageId = poster.document.content.scene.pageOrder[0]!;
  const formats: { kind: string; format: string; bytes: number }[] = [];
  for (const format of ['png', 'jpeg', 'svg'] as const) {
    const { result, bytes } = await post(nativeRequest(poster.document, parseNativeExportSelection({ kind: 'poster', format, options: { pageId } }), poster.resources));
    assert.equal(result.pageCount, 1); assert.match(result.fontSetHash!, /^sha256:[a-f0-9]{64}$/);
    if (format === 'svg') { assert.match(bytes.toString(), /<svg/); assert.match(bytes.toString(), /<path/); assert.doesNotMatch(bytes.toString(), /<script/); }
    formats.push({ kind: result.kind, format, bytes: bytes.length });
  }
  poster.document.content.scene.pages['smoke-second'] = { name: 'Second page', background: '#ffffff', childIds: [], size: { width: 400, height: 300 } };
  poster.document.content.scene.pageOrder.push('smoke-second');
  const pdf = await post(nativeRequest(poster.document, { kind: 'poster', format: 'pdf', options: { pageIds: ['smoke-second', pageId], quality: .9 } }, poster.resources));
  const document = await PDFDocument.load(pdf.bytes);
  assert.equal(document.getPageCount(), 2); assert.equal(pdf.result.pageCount, 2);
  assert.ok(document.getPage(0).getWidth() < document.getPage(1).getWidth());
  formats.push({ kind: 'poster', format: 'pdf', bytes: pdf.bytes.length });
  const scene = await sceneWithGlb();
  const pngInput = nativeRequest(scene.document, { kind: 'scene', format: 'png', options: { width: 640, height: 480, viewId: 'default' } }, scene.resources);
  const png = await post(pngInput);
  assert.equal(png.result.widthPx, 640); assert.equal(png.result.heightPx, 480);
  assert.deepEqual((await post(pngInput)).bytes, png.bytes, 'Fixed Scene bytes must render reproducibly.');
  for (const result of await Promise.all([post(pngInput), post(pngInput)])) assert.deepEqual(result.bytes, png.bytes, 'Concurrent contexts must preserve fixed Scene output.');
  formats.push({ kind: 'scene', format: 'png', bytes: png.bytes.length });
  const glb = await post(nativeRequest(scene.document, { kind: 'scene', format: 'glb', options: {} }, scene.resources));
  assert.equal(glb.bytes.subarray(0, 4).toString(), 'glTF'); assert.equal(glb.bytes.readUInt32LE(8), glb.bytes.length);
  const jsonLength = glb.bytes.readUInt32LE(12), gltf = JSON.parse(glb.bytes.subarray(20, 20 + jsonLength).toString()) as { nodes?: { name?: string }[] };
  assert.ok(gltf.nodes?.some(node => node.name === 'Verified triangle'), 'GLB must contain the imported model.');
  formats.push({ kind: 'scene', format: 'glb', bytes: glb.bytes.length });
  const corrupt = structuredClone(pngInput); corrupt.resources[0]!.base64 = Buffer.alloc(corrupt.resources[0]!.reference.sizeBytes).toString('base64');
  const rejected = await fetch(`${options.baseUrl}/v1/native-renders`, { method: 'POST', headers, body: JSON.stringify(corrupt) });
  assert.equal(rejected.status, 422); assert.equal((await rejected.json() as { error: { code: string } }).error.code, 'native_render_integrity');
  const forbidden = structuredClone(pngInput); forbidden.document['url'] = `${options.tripwireUrl}/native-document`; forbidden.sourceContentHash = digestJson(forbidden.document);
  assert.equal((await fetch(`${options.baseUrl}/v1/native-renders`, { method: 'POST', headers, body: JSON.stringify(forbidden) })).status, 422);

  if (linux) {
    await idleRenderers(options.servicePid, engine);
    const controller = new AbortController();
    const large = nativeRequest(scene.document, { kind: 'scene', format: 'png', options: { width: 2048, height: 2048, viewId: 'default' } }, scene.resources);
    const pending = post(large, controller.signal).then(() => false, () => true);
    let active = false;
    for (let attempt = 0; attempt < 500; attempt++) { if ((await nativeProcesses(options.servicePid, engine, true)).length) { active = true; break; } await delay(10); }
    assert.ok(active, 'The cancelled native export must enter an actual browser renderer.');
    const observed = await nativeProcesses(options.servicePid, engine);
    controller.abort(); assert.equal(await pending, true); await idleRenderers(options.servicePid, engine, observed);
    assert.deepEqual((await post(pngInput)).bytes, png.bytes, 'Native render capacity must recover after cancellation.');
    await idleRenderers(options.servicePid, engine);
  }

  // Only trusted test packaging controls this directory. Production requests cannot
  // supply code or URLs; this probe exercises the same route/CSP fail-closed boundary.
  const directory = await mkdtemp(join(tmpdir(), 'canvas-native-gate-'));
  assert.ok(resolve(directory).startsWith(`${resolve(tmpdir())}${sep}canvas-native-gate-`));
  await writeFile(join(directory, 'entry.js'), `window.canvasNativeRender=async()=>{
    for(const url of ${JSON.stringify([`${options.tripwireUrl}/native-fetch`, 'file:///etc/passwd', '/missing.js', '/entry.js?secret=1', '/assets/missing.wasm', '/assets/missing.wasm?secret=1'])}){
      let blocked=false;try{await fetch(url)}catch{blocked=true}if(!blocked)return{ok:false,code:'network_allowed',message:url};
    }
    for(const url of ${JSON.stringify([options.tripwireUrl.replace('http:', 'ws:') + '/native-socket', 'wss://canvas-native-render.invalid/assets/socket'])}){
      const blocked=await new Promise(resolve=>{try{const socket=new WebSocket(url);const timer=setTimeout(()=>{socket.close();resolve(false)},2000);socket.onmessage=()=>{clearTimeout(timer);socket.close();resolve(false)};socket.onclose=()=>{clearTimeout(timer);resolve(true)};socket.onerror=()=>{clearTimeout(timer);resolve(true)}}catch{resolve(true)}});
      if(!blocked)return{ok:false,code:'network_allowed',message:url};
    }
    return{ok:false,code:'isolation_verified',message:'All prohibited fetches were blocked.'};
  };`);
  const executablePath = process.env[engine === 'firefox' ? 'BROWSER_RUNNER_FIREFOX_EXECUTABLE_PATH' : 'BROWSER_EXECUTABLE_PATH'];
  const isolation = createNativeRenderer(engine, { maximumConcurrentRenders: 1, assetDirectory: directory, ...(executablePath ? { executablePath } : {}) });
  try { await assert.rejects(isolation.render(pngInput), (error: unknown) => error instanceof NativeRendererError && error.code === 'isolation_verified'); }
  finally { await isolation.close(); await rm(directory, { recursive: true, force: true }); }
  if (linux) { await idleRenderers(options.servicePid, engine); await idleRenderers(process.pid, engine); }
  return { renderer: nativeRendererVersion(engine), engine, formats, fixedFontAndGlbResources: true, orderedPdf: true,
    resourceIntegrity: true, externalHttpFileAndSocketBlocked: true, cancellationCleanup: linux, runtimeSandboxVerified: linux };
}

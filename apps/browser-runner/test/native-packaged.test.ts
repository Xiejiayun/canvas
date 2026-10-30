import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { nativeEngine } from '../src/native-renderer.js';

test('built Node service and its packaged native browser assets complete the native smoke', { timeout: 180_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'canvas-native-package-test-'));
  assert.ok(resolve(directory).startsWith(`${resolve(tmpdir())}${sep}canvas-native-package-test-`));
  const token = randomUUID(), tokenFile = join(directory, 'token'); await writeFile(tokenFile, token);
  let outbound = 0;
  const tripwire = createServer((_request, reply) => { outbound++; reply.end('unexpected native outbound request'); });
  tripwire.on('upgrade', (_request, socket) => { outbound++; socket.destroy(); });
  await new Promise<void>(done => tripwire.listen(0, '127.0.0.1', done));
  const tripwireAddress = tripwire.address(); assert.ok(tripwireAddress && typeof tripwireAddress !== 'string');
  const portReservation = createServer();
  await new Promise<void>(done => portReservation.listen(0, '127.0.0.1', done));
  const address = portReservation.address(); assert.ok(address && typeof address !== 'string');
  await new Promise<void>(done => portReservation.close(() => done()));
  const root = fileURLToPath(new URL('../', import.meta.url));
  const engine = nativeEngine(process.env['BROWSER_RUNNER_NATIVE_ENGINE']);
  const child = spawn(process.execPath, ['dist/index.js'], { cwd: root, windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HOST: '127.0.0.1', PORT: String(address.port), BROWSER_RUNNER_UI_ENGINE: 'chromium', BROWSER_RUNNER_NATIVE_ENGINE: engine, BROWSER_RUNNER_TOKEN_FILE: tokenFile, NODE_ENV: 'production' } });
  let logs = ''; child.stdout.on('data', data => { logs = (logs + String(data)).slice(-16000); }); child.stderr.on('data', data => { logs = (logs + String(data)).slice(-16000); });
  const closed = new Promise<void>(done => child.once('close', () => done()));
  try {
    const baseUrl = `http://127.0.0.1:${address.port}`;
    let ready = false;
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await fetch(`${baseUrl}/health`).then(response => response.ok).catch(() => false)) { ready = true; break; }
      assert.equal(child.exitCode, null, logs); await delay(100);
    }
    assert.ok(ready, logs);
    const { verifyPackagedNativeRenderer } = await import(new URL('../dist/native-smoke.js', import.meta.url).href);
    const result = await verifyPackagedNativeRenderer({ baseUrl, token, tripwireUrl: `http://127.0.0.1:${tripwireAddress.port}`, servicePid: child.pid, engine, requireLinuxSandbox: process.platform === 'linux' });
    assert.equal(outbound, 0); assert.equal(result.formats.length, 6);
    const output = fileURLToPath(new URL('../../../output/native-server-exports/', import.meta.url));
    await mkdir(output, { recursive: true });
    await writeFile(join(output, 'packaged-report.json'), JSON.stringify({ platform: process.platform, ...result }, null, 2));
  } catch (error) { throw new Error(`Packaged native smoke failed.\n${logs}`, { cause: error }); }
  finally { child.kill('SIGTERM'); await closed; await new Promise<void>(done => tripwire.close(() => done())); await rm(directory, { recursive: true, force: true }); }
});

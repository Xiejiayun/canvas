import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomInt } from 'node:crypto';
import { lstat, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

/** One authenticated local display per export; no ambient DISPLAY or shared X server. */
export class NativeDisplay {
  #child?: ChildProcess;
  #exited?: Promise<void>;
  #display?: number;
  #closing?: Promise<void>;

  async start(directory: string, signal: AbortSignal): Promise<Record<string, string>> {
    signal.throwIfAborted();
    const number = randomInt(1000, 65_536), display = `:${number}`;
    const lock = `/tmp/.X${number}-lock`, socket = `/tmp/.X11-unix/X${number}`;
    // Never attach to or remove somebody else's display, even on a random collision.
    for (const path of [lock, socket]) {
      try { await lstat(path); throw new Error('Native display allocation collided; retry the export.'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
    const authority = join(directory, 'native-display-authority');
    const field = (bytes: Buffer) => { const length = Buffer.alloc(2); length.writeUInt16BE(bytes.length); return Buffer.concat([length, bytes]); };
    await writeFile(authority, Buffer.concat([Buffer.from([255, 255]), field(Buffer.alloc(0)), field(Buffer.from(String(number))), field(Buffer.from('MIT-MAGIC-COOKIE-1')), field(randomBytes(16))]), { mode: 0o600 });
    signal.throwIfAborted();
    const child = spawn('/usr/bin/Xvfb', [display, '-screen', '0', '2048x2048x24', '-nolisten', 'tcp', '-noreset', '-auth', authority], {
      detached: true, stdio: 'ignore', windowsHide: true, env: { LANG: 'C.UTF-8' },
    });
    this.#child = child; this.#display = number;
    let failure: Error | undefined;
    child.once('error', error => { failure = error; });
    this.#exited = new Promise(resolve => child.once('close', () => resolve()));
    for (let attempt = 0; attempt < 100; attempt++) {
      signal.throwIfAborted();
      if (failure) throw failure;
      if (child.exitCode !== null || child.signalCode !== null) throw new Error('Native display exited before becoming ready.');
      const owner = await readFile(lock, 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return ''; throw error; });
      if (owner.trim() === String(child.pid) && await lstat(socket).then(stat => stat.isSocket(), (error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return false; throw error; })) {
        return { DISPLAY: display, XAUTHORITY: authority, LIBGL_ALWAYS_SOFTWARE: '1', GALLIUM_DRIVER: 'llvmpipe' };
      }
      await delay(50, undefined, { signal });
    }
    throw new Error('Authenticated native display did not become ready.');
  }

  close(): Promise<void> {
    return this.#closing ??= (async () => {
      const child = this.#child;
      if (!child?.pid) return;
      const kill = (signal: NodeJS.Signals) => { try { process.kill(-child.pid!, signal); } catch { child.kill(signal); } };
      if (child.exitCode === null && child.signalCode === null) {
        kill('SIGTERM');
        const stopped = await Promise.race([this.#exited!.then(() => true), delay(1000).then(() => false)]);
        if (!stopped) kill('SIGKILL');
      }
      await this.#exited;
      // Xvfb normally removes these on SIGTERM. After forced termination, unlink
      // only this exact display when its lock still identifies our child PID.
      const lock = `/tmp/.X${this.#display}-lock`, socket = `/tmp/.X11-unix/X${this.#display}`;
      const owner = await readFile(lock, 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return ''; throw error; });
      if (owner.trim() === String(child.pid)) {
        const stat = await lstat(socket).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return undefined; throw error; });
        if (stat?.isSocket() && stat.uid === process.getuid?.()) await rm(socket);
        await rm(lock);
      }
    })();
  }
}

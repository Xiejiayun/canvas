import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { FirefoxUiRenderer } from "../src/firefox-ui-renderer.js";

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

async function processIsRunning(pid: number, readStat: (path: string, encoding: BufferEncoding) => Promise<string> = readFile): Promise<boolean> {
  try {
    const stat = await readStat(`/proc/${pid}/stat`, "utf8");
    // A container without init can retain a dead orphan until PID 1 reaps it.
    const state = stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3);
    return state !== "Z" && state !== "X";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ESRCH") return false;
    throw error;
  }
}

test("processIsRunning treats both ENOENT and ESRCH from Linux procfs as exited", async () => {
  const errWithCode = (code: string) => Object.assign(new Error(code), { code });
  assert.equal(await processIsRunning(42, async () => { throw errWithCode("ENOENT"); }), false);
  assert.equal(await processIsRunning(42, async () => { throw errWithCode("ESRCH"); }), false);
  assert.equal(await processIsRunning(42, async () => "42 (sleep) S 1 42 42 0 -1"), true);
  assert.equal(await processIsRunning(42, async () => "42 (sleep) Z 1 42 42 0 -1"), false);
  await assert.rejects(processIsRunning(42, async () => { throw errWithCode("EACCES"); }), { code: "EACCES" });
});

test("Firefox cleans its owned process group and profile after the leader exits first", {
  skip: process.platform !== "linux" ? "Firefox process-group cleanup uses Linux /proc." : false,
  timeout: 10_000,
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), "canvas-firefox-cleanup-test-"));
  const executablePath = join(directory, "fake-browser.sh");
  const pidPath = join(directory, "descendant-pid");
  const profilePath = join(directory, "profile-path");
  // The descendant closes inherited stdio so Node observes the leader's close
  // before renderer cleanup. It stays in the renderer's detached process group.
  await writeFile(executablePath, `#!/bin/sh\n/bin/sleep 30 >/dev/null 2>&1 &\nprintf '%s' "$!" > ${shellQuote(pidPath)}\nprintf '%s' "$HOME" > ${shellQuote(profilePath)}\nexit 0\n`, { mode: 0o700 });
  const renderer = new FirefoxUiRenderer({ maximumConcurrentRenders: 1, executablePath });
  const html = Buffer.from('<!doctype html><html><body><main class="canvas-render-document"><section class="canvas-render-page"></section></main></body></html>');
  let descendantPid: number | undefined;
  try {
    await assert.rejects(renderer.render({
      schemaVersion: 1,
      renderId: "leader-exit-cleanup",
      format: "png",
      htmlBase64: html.toString("base64"),
      htmlBytes: html.length,
      htmlSha256: `sha256:${createHash("sha256").update(html).digest("hex")}`,
      pageCount: 1,
      viewportWidth: 400,
      maxOutputBytes: 100_000,
    }), /Firefox exited before its loopback renderer became ready/u);
    descendantPid = Number(await readFile(pidPath, "utf8"));
    assert.ok(Number.isSafeInteger(descendantPid) && descendantPid > 1);
    for (let attempt = 0; attempt < 50 && await processIsRunning(descendantPid); attempt++) await delay(20);
    assert.equal(await processIsRunning(descendantPid), false, "A live descendant must not survive its render session.");
    const profile = await readFile(profilePath, "utf8");
    await assert.rejects(access(profile), { code: "ENOENT" });
  } finally {
    if (descendantPid === undefined) descendantPid = Number(await readFile(pidPath, "utf8").catch(() => "NaN"));
    if (Number.isSafeInteger(descendantPid) && descendantPid > 1) {
      try { process.kill(descendantPid, "SIGKILL"); } catch { /* The owned process may already be gone. */ }
    }
    await renderer.close();
    await rm(directory, { recursive: true, force: true });
  }
});

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { expect, it } from "vitest";
import type { createSubmissionRecoveryStore } from "./submission-recovery-store";

interface StoreHarnessWindow extends Window { createSubmissionRecoveryStore: typeof createSubmissionRecoveryStore }

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");

it("keeps request identities and receipts isolated across browser connections, quota failures and reload", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const cacheRoot = resolve(root, "node_modules/.cache/submission-store-tests");
  mkdirSync(cacheRoot, { recursive: true });
  const cacheDir = mkdtempSync(resolve(cacheRoot, "vite-"));
  const vite = await createServer({ root, cacheDir, configFile: false, appType: "custom", logLevel: "error", optimizeDeps: { entries: [], noDiscovery: true },
    plugins: [{ name: "submission-store-test", configureServer(server) { server.middlewares.use((request, response, next) => {
      if (request.url !== "/test") return next();
      response.setHeader("content-type", "text/html"); response.end('<!doctype html><html><head><link rel="icon" href="data:,"></head><body>Submission storage boundary test<script type="module">import {createSubmissionRecoveryStore} from "/src/client/submission-recovery-store.ts"; window.createSubmissionRecoveryStore = createSubmissionRecoveryStore;</script></body></html>');
    }); } }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } });
  await vite.listen(); const address = vite.httpServer!.address(); assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true, ...(process.env["BROWSER_EXECUTABLE_PATH"] ? { executablePath: process.env["BROWSER_EXECUTABLE_PATH"] } : {}) });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${address.port}/test`);
    await page.waitForFunction(() => typeof (window as unknown as StoreHarnessWindow).createSubmissionRecoveryStore === "function");
    const result = await page.evaluate(async () => {
      const { createSubmissionRecoveryStore } = window as unknown as StoreHarnessWindow;
      const first = createSubmissionRecoveryStore(), second = createSubmissionRecoveryStore();
      const scope = { actorId: "owner-a", projectId: "project-a" };
      const input = { id: "first", scope, entry: "home" as const, request: { canvasId: "original" }, draft: { prompt: "同一份原始需求", images: [], artifactReferences: [], outputChoice: "auto" } };
      const [a, b] = await Promise.all([first.prepare(input), second.prepare({ ...input, id: "second", request: { canvasId: "different" } })]);
      const sameDraftRecords = await first.list(scope);
      const sending = await first.advance(scope, a.id, a.revision, { phase: "sending", canvasId: "confirmed-canvas" });
      const staleWrite = await second.advance(scope, a.id, a.revision, { phase: "unconfirmed" }).then(() => "unexpected success", (error: Error) => error.message);
      const replaceReceipt = await first.advance(scope, a.id, sending.revision, { phase: "unconfirmed", canvasId: "other-canvas" }).then(() => "unexpected success", (error: Error) => error.message);
      const removeUnconfirmed = await first.removeCompleted(scope, a.id, sending.revision).then(() => "unexpected success", (error: Error) => error.message);
      const conflictingRequest = await first.prepare({ ...input, id: a.id, request: { canvasId: "overwritten" } }).then(() => "unexpected success", (error: Error) => error.message);
      const staleDismissal = await second.dismiss!(scope, b.id, b.revision).then(() => "unexpected success", (error: Error) => error.message);
      const otherActor = await second.list({ ...scope, actorId: "owner-b" });
      const otherBoard = await second.list({ ...scope, boardId: "other-board" });
      const add = IDBObjectStore.prototype.add;
      let quotaFailure: string;
      try {
        IDBObjectStore.prototype.add = function () { throw new DOMException("Controlled storage-full fault", "QuotaExceededError"); };
        quotaFailure = await first.prepare({ ...input, id: "quota-failure", entry: "agent" }).then(() => "unexpected success", (error: Error) => error.message);
      } finally { IDBObjectStore.prototype.add = add; }
      const preserved = await first.read(scope, a.id), absent = await first.read(scope, "quota-failure");
      first.close(); second.close();
      return { ids: [a.id, b.id], count: sameDraftRecords.records.length, preserved, absent, staleWrite, staleDismissal, replaceReceipt, removeUnconfirmed, conflictingRequest, otherActor: otherActor.records, otherBoard: otherBoard.records, quotaFailure };
    });
    expect(result.ids[0]).toBe(result.ids[1]); expect(result.count).toBe(1);
    expect(result.preserved).toMatchObject({ revision: 2, draft: { prompt: "同一份原始需求" } });
    expect(result.staleDismissal).toContain("未放弃");
    expect(result.preserved.checkpoint).toEqual({ phase: "sending", canvasId: "confirmed-canvas" });
    expect(result.absent).toBeUndefined(); expect(result.otherActor).toEqual([]); expect(result.otherBoard).toEqual([]);
    expect(result.staleWrite).toContain("旧回调没有覆盖"); expect(result.replaceReceipt).toContain("不能丢失或替换");
    expect(result.removeUnconfirmed).toContain("不能清理"); expect(result.conflictingRequest).toContain("另一份输入"); expect(result.quotaFailure).toContain("storage-full");
    await page.reload();
    await page.waitForFunction(() => typeof (window as unknown as StoreHarnessWindow).createSubmissionRecoveryStore === "function");
    const afterReload = await page.evaluate(async (id: string) => {
      const { createSubmissionRecoveryStore } = window as unknown as StoreHarnessWindow;
      const store = createSubmissionRecoveryStore(), scope = { actorId: "owner-a", projectId: "project-a" };
      const original = await store.read(scope, id);
      if (original === undefined) throw new Error("Reload lost the original request.");
      const completed = await store.advance(scope, id, original.revision, { ...original.checkpoint, phase: "completed", generationId: "saved-generation" });
      const next = await store.prepare({ id: "next-explicit-submission", scope, entry: "home", request: { canvasId: "new-canvas" }, draft: original.draft });
      const reopenCompleted = await store.advance(scope, id, completed.revision, { phase: "sending" }).then(() => "unexpected success", (error: Error) => error.message);
      const open = indexedDB.open("canvas-submission-recovery", 1);
      const db = await new Promise<IDBDatabase>((done, fail) => { open.onsuccess = () => done(open.result); open.onerror = () => fail(open.error); });
      await new Promise<void>((done, fail) => {
        const tx = db.transaction("submissions", "readwrite"), records = tx.objectStore("submissions").getAll();
        records.onsuccess = () => {
          const raw = records.result.find(record => record.value.id === next.id);
          raw.value.schemaVersion = 999; tx.objectStore("submissions").put(raw);
        };
        tx.oncomplete = () => done(); tx.onabort = () => fail(tx.error);
      });
      const list = await store.list(scope);
      const independent = { id: "after-unreadable", scope, entry: "home" as const, request: { canvasId: "separate-canvas" }, draft: { ...original.draft, prompt: "新的一份明确提交" } };
      const blocked = await store.prepare(independent).then(() => "unexpected success", (error: Error) => error.message);
      const rawBefore = await new Promise<unknown[]>((done, fail) => {
        const request = db.transaction("submissions").objectStore("submissions").getAll(); request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error);
      });
      const explicitlyCreated = await store.prepare(independent, { allowUnreadableHomeRecords: true });
      const reused = await store.prepare({ ...independent, id: "second-tab-explicit", request: { canvasId: "second-tab" } }, { allowUnreadableHomeRecords: true });
      const rawAfter = await new Promise<unknown[]>((done, fail) => {
        const request = db.transaction("submissions").objectStore("submissions").getAll(); request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error);
      });
      const count = await new Promise<number>((done, fail) => {
        const request = db.transaction("submissions").objectStore("submissions").count();
        request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error);
      });
      db.close(); store.close();
      return { original, nextId: next.id, reopenCompleted, unreadable: list.unreadable, readable: list.records.length, count, blocked, explicitlyCreated, reused, rawBefore, rawAfter };
    }, result.ids[0]);
    expect(afterReload.original).toEqual(result.preserved); expect(afterReload.nextId).not.toBe(result.ids[0]);
    expect(afterReload.reopenCompleted).toContain("已完成"); expect(afterReload.unreadable).toBe(1); expect(afterReload.readable).toBe(1); expect(afterReload.count).toBe(3);
    expect(afterReload.blocked).toContain("版本无效或不受支持");
    expect(afterReload.explicitlyCreated.id).toBe("after-unreadable"); expect(afterReload.reused.id).toBe(afterReload.explicitlyCreated.id);
    for (const raw of afterReload.rawBefore) expect(afterReload.rawAfter).toContainEqual(raw);
    const reconnected = await page.evaluate(async (id: string) => {
      const { createSubmissionRecoveryStore } = window as unknown as StoreHarnessWindow;
      const scope = { actorId: "owner-a", projectId: "project-a" };
      let database: IDBDatabase | undefined;
      const factory = { open(name: string, version?: number) {
        const request = indexedDB.open(name, version);
        request.addEventListener("success", () => { database = request.result; });
        return request;
      } } as IDBFactory;
      const store = createSubmissionRecoveryStore(factory);
      await store.list(scope);
      if (!database) throw new Error("No active recovery database");
      database.close();
      database.dispatchEvent(new Event("close"));
      const retained = await store.read(scope, id);
      store.close();
      return retained;
    }, afterReload.explicitlyCreated.id);
    expect(reconnected).toEqual(afterReload.explicitlyCreated);
  } finally {
    await browser.close(); await vite.close(); assert.equal(dirname(cacheDir), cacheRoot); rmSync(cacheDir, { recursive: true });
  }
}, 60_000);

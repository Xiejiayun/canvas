import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { build } from "tsup";
import { afterEach, expect, it, vi } from "vitest";
import { LocalSessionStore } from "./local-session-store.js";
import { createDesktopGenerationRecovery, DesktopGenerationJournal, type DesktopGenerationRequest } from "./desktop-generation-journal.js";
import { parseDesktopGenerationInput } from "./desktop-model-service.js";

const scope = { sessionId: "session", projectId: "project", actorId: "owner" };
const snapshot = { projectId: scope.projectId, projectName: "Original", intent: "Original brief", prototypes: [], conversations: [] };
const directories: string[] = [], stores: LocalSessionStore[] = [], databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) if (db.isOpen) db.close();
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) {
    const absolute = resolve(directory); assert.equal(dirname(absolute), resolve(tmpdir())); assert.ok(absolute.includes("canvas-generation-journal-"));
    rmSync(absolute, { recursive: true });
  }
});
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "canvas-generation-journal-")); directories.push(directory);
  const path = join(directory, "canvas.sqlite3"), store = new LocalSessionStore(path); stores.push(store);
  store.setActiveAccount("owner"); store.save({ sessionId: scope.sessionId, snapshot });
  const db = new DatabaseSync(path); databases.push(db); db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
  return { directory, path, store, db, journal: store.generationJournal };
}
const request = (id = "submission"): DesktopGenerationRequest => ({ id, scope: { ...scope }, input: { ...parseDesktopGenerationInput({ intent: "Original architecture", prototypeId: "same-artifact", artifactKind: "diagram", sessionId: scope.sessionId }) } });
const result = { document: { kind: "diagram", prototypeId: "same-artifact", title: "Original result" }, providerId: "controlled" };

it("upgrades version 5 without changing sessions or sync payloads and rolls back a failed migration", () => {
  const f = fixture(), before = f.db.prepare("SELECT * FROM desktop_session").all(), outbox = f.db.prepare("SELECT * FROM sync_outbox").all();
  f.store.close(); stores.splice(stores.indexOf(f.store), 1);
  f.db.exec("DROP TABLE desktop_generation_receipt; PRAGMA user_version=5; CREATE TABLE desktop_generation_receipt (conflict TEXT);");
  expect(() => new LocalSessionStore(f.path)).toThrow();
  expect(f.db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 5 });
  expect(f.db.prepare("SELECT * FROM desktop_session").all()).toEqual(before);
  expect(f.db.prepare("SELECT * FROM sync_outbox").all()).toEqual(outbox);
  f.db.exec("DROP TABLE desktop_generation_receipt;");
  const upgraded = new LocalSessionStore(f.path); stores.push(upgraded);
  expect(f.db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 7 });
  expect(f.db.prepare("SELECT * FROM desktop_session").all()).toEqual(before);
  expect(f.db.prepare("SELECT * FROM sync_outbox").all()).toEqual(outbox);
  expect(upgraded.generationJournal.list(scope)).toEqual({ records: [], unreadable: 0 });
});

it("retains exact submissions, isolates identities and claims execution once across database connections", () => {
  const f = fixture(), second = new DesktopGenerationJournal(f.db), input = request();
  const saved = f.journal.prepare(input);
  expect(saved).toMatchObject({ schemaVersion: 1, state: "prepared", input: input.input });
  expect(second.prepare({ ...input, input: { artifactKind: "diagram", prototypeId: "same-artifact", intent: "Original architecture", sessionId: scope.sessionId } })).toEqual(saved);
  expect(() => second.prepare({ ...input, input: { ...input.input, intent: "Replaced" } })).toThrow(/different input/);
  expect(second.read({ ...scope, actorId: "another-owner" }, input.id)).toBeUndefined();
  expect(() => second.prepare({ ...input, scope: { ...scope, projectId: "other-project" } })).toThrow(/original local Canvas/);
  expect(() => second.prepare({ ...input, scope: { ...scope, sessionId: "missing" } })).toThrow(/original local Canvas/);
  const token = f.journal.claim(scope, input.id)!; expect(token).toBeTruthy(); expect(second.claim(scope, input.id)).toBeUndefined();
  expect(() => second.complete(scope, input.id, "wrong-token", result)).toThrow(/does not own/);
  f.journal.complete(scope, input.id, token, result);
  expect(second.read(scope, input.id)).toMatchObject({ state: "completed", result });
  expect(() => second.complete(scope, input.id, token, { ...result, providerId: "changed" })).toThrow(/cannot be replaced/);
  expect(f.journal.prepare(request("separate-edit")).state).toBe("prepared");
  f.store.archive(scope.sessionId);
  expect(() => f.journal.prepare(request("after-archive"))).toThrow(/original local Canvas/);
});

it("preserves corrupt records without offering replay and rejects non-JSON requests", () => {
  const f = fixture(); f.journal.prepare(request());
  f.db.exec("UPDATE desktop_generation_receipt SET request_json='damaged';");
  const damaged = f.db.prepare("SELECT * FROM desktop_generation_receipt").all();
  expect(f.journal.list(scope)).toEqual({ records: [], unreadable: 1 });
  expect(() => f.journal.read(scope, "submission")).toThrow(/damaged/);
  expect(() => f.journal.claim(scope, "submission")).toThrow(/damaged/);
  expect(f.db.prepare("SELECT * FROM desktop_generation_receipt").all()).toEqual(damaged);
  for (const value of [undefined, NaN, new Date(), () => undefined]) expect(() => f.journal.prepare({ ...request("invalid"), input: { value } })).toThrow();
  expect(() => parseDesktopGenerationInput({ ...request().input, apiKey: "must-not-be-retained" })).toThrow(/unsupported field/);
});

it("retains a received result when its checkpoint write fails and never invokes the provider again", async () => {
  const f = fixture(), generate = vi.fn(async () => result), authorize = vi.fn();
  const runner = createDesktopGenerationRecovery(f.journal, { authorize, generate });
  f.db.exec("CREATE TRIGGER fail_generation_receipt BEFORE UPDATE OF result_json ON desktop_generation_receipt BEGIN SELECT RAISE(ABORT, 'controlled receipt write failure'); END;");
  await expect(runner.resume(request())).rejects.toThrow(/controlled receipt write failure/);
  expect(f.journal.read(scope, "submission")?.state).toBe("started"); expect(generate).toHaveBeenCalledTimes(1);
  f.db.exec("DROP TRIGGER fail_generation_receipt;");
  expect(await runner.resume(request())).toEqual({ status: "completed", replayed: true, result });
  expect(generate).toHaveBeenCalledTimes(1);
  expect(f.journal.read(scope, "submission")?.result).toEqual(result);
});

it("shares an active request, saves its result for the original account and withholds late delivery", async () => {
  const f = fixture(); let actor = "owner", finish!: (result: Record<string, unknown>) => void;
  const generate = vi.fn(() => new Promise<Record<string, unknown>>(done => { finish = done; }));
  const runner = createDesktopGenerationRecovery(f.journal, { authorize: candidate => { if (candidate.actorId !== actor) throw new Error("Account changed"); }, generate });
  const first = runner.resume(request()), second = runner.resume(request());
  expect(first).toBe(second); actor = "another-owner"; finish(result);
  await expect(first).rejects.toThrow(/Account changed/); expect(generate).toHaveBeenCalledTimes(1);
  expect(f.journal.read(scope, "submission")).toMatchObject({ state: "completed", result });
  actor = "owner"; expect(await runner.resume(request())).toMatchObject({ status: "completed", replayed: true, result }); expect(generate).toHaveBeenCalledTimes(1);
});

async function buildRecoveryFixture(directory: string) {
  // Keep the four independent Node processes, but compile their shared fixture once.
  // Repeating tsx's cold module loading in each process can exhaust its 30 s budget.
  const outDir = join(directory, "runner");
  await build({
    config: false, silent: true, splitting: false,
    entry: { "desktop-generation-process": fileURLToPath(new URL("./fixtures/desktop-generation-process.ts", import.meta.url)) },
    platform: "node", target: "node24", format: "esm", outDir,
    outExtension: () => ({ js: ".mjs" }),
    // The temporary directory has no node_modules. As in the desktop build,
    // bundled CommonJS parsers still need require for Node builtins.
    noExternal: [/^@societas\//, "undici"],
    banner: { js: 'import { createRequire as createBundledRequire } from "node:module"; const require = createBundledRequire(import.meta.url);' },
  });
  return join(outDir, "desktop-generation-process.mjs");
}

async function child(entry: string, directory: string, mode: "complete" | "interrupt" | "reopen") {
  const worker = spawn(process.execPath, [entry, directory, mode], { stdio: ["ignore", "ignore", "pipe", "ipc"], windowsHide: true });
  let stderr = "", timedOut = false;
  let outcome: { event: string; pid?: number; outcome?: unknown } | undefined;
  worker.stderr?.on("data", chunk => { stderr += String(chunk); });
  worker.once("message", value => {
    outcome = value as typeof outcome;
    if (mode === "interrupt" && outcome?.event === "provider-started") worker.kill("SIGKILL");
  });
  const timeout = setTimeout(() => { timedOut = true; worker.kill("SIGKILL"); }, 30_000);
  try {
    // Wait for stderr and IPC to drain before deciding whether a receipt is missing.
    await once(worker, "close");
    const status = worker.signalCode ?? worker.exitCode;
    if (timedOut) throw new Error(`Desktop ${mode} process timed out after 30 s (${status}). ${stderr}`);
    if (!outcome) throw new Error(`Desktop ${mode} process exited without a receipt (${status}). ${stderr}`);
    if (mode === "interrupt") {
      expect(outcome.event).toBe("provider-started");
      expect(worker.killed).toBe(true);
    } else {
      expect(worker.exitCode, stderr).toBe(0);
      expect(outcome.event).toBe("result");
    }
    return { ...outcome, stderr };
  } finally {
    clearTimeout(timeout);
    if (worker.exitCode === null && worker.signalCode === null) worker.kill("SIGKILL");
  }
}

it("reopens a completed result in a separate process and leaves a killed provider call unconfirmed", async () => {
  const complete = fixture();
  const entry = await buildRecoveryFixture(complete.directory);
  const first = await child(entry, complete.directory, "complete"), reopened = await child(entry, complete.directory, "reopen");
  expect(first?.outcome, first.stderr).toMatchObject({ status: "completed", replayed: false });
  expect(reopened?.outcome).toMatchObject({ status: "completed", replayed: true });
  expect(reopened?.pid).not.toBe(first?.pid);
  expect(readFileSync(join(complete.directory, "provider-calls.txt"), "utf8")).toBe("called\n");
  const interrupted = fixture();
  await child(entry, interrupted.directory, "interrupt");
  const recovered = await child(entry, interrupted.directory, "reopen");
  expect(recovered?.outcome).toMatchObject({ status: "unconfirmed" });
  expect(readFileSync(join(interrupted.directory, "provider-calls.txt"), "utf8")).toBe("called\n");
  expect(interrupted.db.prepare("SELECT state FROM desktop_generation_receipt WHERE request_id='submission'").get()).toEqual({ state: "started" });
}, 90_000);

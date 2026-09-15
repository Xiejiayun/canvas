import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { PermissionRequest } from "@github/copilot-sdk";
import { canvasToolPolicy, publicToolUrl } from "../src/copilot-tool-policy.js";
import { assertWorkspaceFiles, readWorkspaceCheckpoint, restoreWorkspaceCheckpoint, resolveWorkspacePath } from "../src/copilot-tool-workspace.js";

async function fixture() {
  const base = await mkdtemp(join(tmpdir(), "canvas-policy-test-"));
  const directory = join(base, "workspace");
  const skillsDirectory = join(base, "skills");
  await Promise.all([mkdir(directory), mkdir(skillsDirectory)]);
  await writeFile(join(base, "private.txt"), "another tenant's data");
  const policy = canvasToolPolicy({ directory, skillsDirectory, customToolNames: ["canvas_bash"], signal: new AbortController().signal, resolveHost: async () => [{ address: "93.184.216.34", family: 4 }] });
  const hook = (toolName: string, toolArgs: unknown) => policy.hooks.onPreToolUse!({ toolName, toolArgs, sessionId: "test", timestamp: new Date(), workingDirectory: directory }, { sessionId: "test" });
  return { base, directory, skillsDirectory, policy, hook, async close() { await rm(base, { recursive: true, force: true }); } };
}

test("native file tools cannot traverse, follow links, or expand host variables", async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.directory, "artifact.json"), "{}");
    assert.equal((await f.hook("view", { path: "artifact.json" }))?.permissionDecision, undefined);
    for (const path of ["../private.txt", join(f.base, "private.txt"), "~/.copilot/config.json", "$HOME/config.json", "%USERPROFILE%/secret"]) {
      assert.equal((await f.hook("view", { path }))?.permissionDecision, "deny", path);
    }
    await link(join(f.base, "private.txt"), join(f.directory, "linked.txt"));
    await assert.rejects(assertWorkspaceFiles(f.directory), /Linked or special/);
    assert.equal((await f.hook("grep", { paths: ".", pattern: "data" }))?.permissionDecision, "deny");
  } finally { await f.close(); }
});

test("workspace recovery restores source exactly without reviving deleted files or overwriting request context", async () => {
  const f = await fixture();
  try {
    await mkdir(join(f.directory, "app"));
    await writeFile(join(f.directory, "request.json"), "Current authorized request");
    await writeFile(join(f.directory, "app", "keep.html"), "Original source");
    await writeFile(join(f.directory, "app", "deleted.html"), "Deleted during the interrupted edit");
    const saved = [{ path: "app/keep.html", content: "Completed source\n" }, { path: "deliverables/notes.md", content: "Saved findings\n" }];
    for (const path of ["../private.txt", "/private.txt", "app/../../private.txt", "Request.json", "references/1.json", "C:\\private.txt"]) {
      await assert.rejects(restoreWorkspaceCheckpoint(f.directory, [{ path, content: "invalid" }]), /saved workspace/);
    }
    assert.equal(await readFile(join(f.directory, "app", "keep.html"), "utf8"), "Original source", "Invalid snapshots must not mutate the existing workspace");
    await restoreWorkspaceCheckpoint(f.directory, saved);
    assert.deepEqual((await readWorkspaceCheckpoint(f.directory)).sort((a, b) => a.path.localeCompare(b.path)), saved);
    await assert.rejects(readFile(join(f.directory, "app", "deleted.html")), { code: "ENOENT" });
    assert.equal(await readFile(join(f.directory, "request.json"), "utf8"), "Current authorized request");
    assert.equal(await readFile(join(f.base, "private.txt"), "utf8"), "another tenant's data");
  } finally { await f.close(); }
});

test("native glob/grep validate every paths entry and patch validates every changed file", async () => {
  const f = await fixture();
  try {
    assert.equal((await f.hook("glob", { paths: [f.directory], pattern: "**/*.json" }))?.permissionDecision, undefined);
    assert.deepEqual((await f.hook("view", { path: "/workspace/request.json" }))?.modifiedArgs, { path: join(f.directory, "request.json") });
    assert.equal((await f.hook("view", { path: "/workspace/../private.txt" }))?.permissionDecision, "deny");
    assert.equal((await f.hook("rg", { paths: "/workspace", pattern: "Browser" }))?.permissionDecision, undefined);
    assert.equal((await f.hook("apply_patch", "*** Begin Patch\n*** Add File: /workspace/valid.txt\n+ok\n*** End Patch"))?.permissionDecision, undefined);
    assert.equal((await f.hook("glob", { paths: [f.directory, f.base], pattern: "*" }))?.permissionDecision, "deny");
    assert.equal((await f.hook("grep", { paths: f.base, pattern: "secret" }))?.permissionDecision, "deny");
    assert.equal((await f.hook("glob", { pattern: "../*" }))?.permissionDecision, "deny");
    assert.equal((await f.hook("apply_patch", { input: "*** Begin Patch\n*** Add File: good.txt\n+ok\n*** Add File: ../bad.txt\n+no\n*** End Patch" }))?.permissionDecision, "deny");
    await symlink(f.skillsDirectory, join(f.directory, "escape"), process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(resolveWorkspacePath(f.directory, "escape/new.txt"), /Linked or special/);
  } finally { await f.close(); }
});

test("native file tools resolve trusted workspace aliases without permitting internal links or sibling paths", async () => {
  const f = await fixture();
  const alias = join(f.base, "workspace-alias");
  try {
    await symlink(f.directory, alias, process.platform === "win32" ? "junction" : "dir");
    await writeFile(join(f.directory, "artifact.json"), "{}");
    const canonical = await realpath(f.directory);
    for (const path of ["artifact.json", join(alias, "artifact.json"), join(canonical, "artifact.json")]) {
      assert.equal(await resolveWorkspacePath(alias, path), join(canonical, "artifact.json"));
    }
    assert.equal(await resolveWorkspacePath(alias, join(alias, "new", "source.txt")), join(canonical, "new", "source.txt"));
    await assertWorkspaceFiles(alias);
    const policy = canvasToolPolicy({ directory: alias, skillsDirectory: f.skillsDirectory, customToolNames: [], signal: new AbortController().signal });
    const result = await policy.hooks.onPreToolUse!({ toolName: "view", toolArgs: { path: "/workspace/artifact.json" }, sessionId: "test", timestamp: new Date(), workingDirectory: alias }, { sessionId: "test" });
    assert.equal(result?.permissionDecision, undefined);
    assert.deepEqual(result?.modifiedArgs, { path: join(alias, "artifact.json") });
    for (const path of ["../private.txt", join(f.base, "private.txt"), join(`${alias}-sibling`, "private.txt")]) {
      await assert.rejects(resolveWorkspacePath(alias, path), /must stay inside/);
    }
    await symlink(f.skillsDirectory, join(f.directory, "escape"), process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(resolveWorkspacePath(alias, join(alias, "escape", "new.txt")), /Linked or special/);
    await link(join(f.base, "private.txt"), join(f.directory, "linked.txt"));
    await assert.rejects(resolveWorkspacePath(alias, join(alias, "linked.txt")), /Linked or special/);
    await assert.rejects(assertWorkspaceFiles(alias), /Linked or special/);
  } finally { await f.close(); }
});

test("research URL policy rejects nonpublic resolution, credentials, ports and schemes", async () => {
  const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];
  assert.equal(await publicToolUrl("https://example.com/path", publicDns), "https://example.com/path");
  for (const url of ["http://example.com", "https://user:secret@example.com", "https://example.com:8443", "file:///etc/passwd"]) await assert.rejects(publicToolUrl(url, publicDns));
  for (const address of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.1.2"]) await assert.rejects(publicToolUrl("https://example.com", async () => [{ address, family: 4 }]), /public network/);
  await assert.rejects(publicToolUrl("https://example.com", async () => [{ address: "93.184.216.34", family: 4 }, { address: "::1", family: 6 }]), /public network/);
});

test("native host shell is rejected and managed approval cannot bypass a file boundary", async () => {
  const f = await fixture();
  try {
    let prompts = 0;
    const policy = canvasToolPolicy({ directory: f.directory, skillsDirectory: f.skillsDirectory, customToolNames: ["canvas_bash"], signal: new AbortController().signal, onInteraction: async () => { prompts += 1; return { kind: "permission", approved: true }; } });
    const request = (value: unknown) => policy.onPermissionRequest(value as PermissionRequest, { sessionId: "test" });
    assert.equal((await request({ kind: "shell", commands: [] })).kind, "reject");
    assert.equal((await request({ kind: "read", path: join(f.base, "private.txt"), managedApprovalRequired: true })).kind, "reject");
    assert.equal(prompts, 0);
    assert.equal((await request({ kind: "read", path: f.directory, managedApprovalRequired: true })).kind, "approve-once");
    assert.equal(prompts, 1);
    assert.equal((await request({ kind: "custom-tool", toolName: "canvas_bash" })).kind, "approve-once");
    assert.equal((await request({ kind: "read", path: f.directory, requestSandboxBypass: true })).kind, "reject");
    assert.equal((await f.hook("task", { agent_type: "general-purpose" }))?.permissionDecision, "deny");
    assert.equal((await f.hook("task", { agent_type: "canvas-reviewer" }))?.permissionDecision, undefined);
  } finally { await f.close(); }
});

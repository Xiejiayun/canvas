import { expect, it } from "vitest";
import { openDrawerFixture } from "../test/workspace-browser";

it("retries the members directory in place and preserves a previous snapshot on a failed refresh", async () => {
  const methods: string[] = [];
  const writes: string[] = [];
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const { page, errors } = await openDrawerFixture(`
    import React from "react";
    import { createRoot } from "react-dom/client";
    import "/src/client/styles.css";
    import { ProjectMembersDrawer } from "/src/client/WorkspaceShell.tsx";

    const root = createRoot(document.getElementById("root"));
    root.render(React.createElement(ProjectMembersDrawer, {
      projectId: "project-1", currentActorId: "owner-1", onClose: () => root.unmount(),
    }));
  `, async (page) => {
    await page.route("**/api/projects/project-1/access-requests", (route) => route.fulfill({ json: { accessRequests: [] } }));
    await page.route("**/api/projects/project-1/api-tokens", (route) => route.fulfill({ json: { apiTokens: [] } }));
    await page.route("**/api/projects/project-1/members/member-1/role", (route) => {
      writes.push(route.request().method());
      return route.fulfill({ json: {} });
    });
    await page.route("**/api/projects/project-1/members", async (route) => {
      methods.push(route.request().method());
      if (methods.length === 2) await pending;
      if (methods.length % 2 === 1) return route.fulfill({ status: 503, json: { rejection: { message: "Member service offline" } } });
      const now = "2026-12-01T12:00:00.000Z";
      const member = { projectId: "project-1", actorId: "member-1", email: "member@example.invalid", displayName: "Morgan", role: writes.length === 0 ? "viewer" : "commenter", createdAt: now, updatedAt: now };
      return route.fulfill({ json: { members: [member] } });
    });
  });
  const panel = page.getByRole("dialog", { name: "Project members" });
  const error = panel.getByRole("alert");
  const retry = panel.getByRole("button", { name: "Retry loading members" });
  const refresh = panel.getByRole("button", { name: "Refresh members" });
  await error.waitFor();
  expect(await error.textContent()).toContain("Member service offline");
  expect(await panel.innerText()).not.toContain("Loading");
  expect(await panel.getByText("No pending requests.").count()).toBe(0);
  try {
    await retry.click();
    await expect.poll(() => methods.length).toBe(2);
    expect(await refresh.isDisabled()).toBe(true);
    expect(await panel.innerText()).toContain("Loading members");
    expect(await error.count()).toBe(0);
  } finally {
    release();
  }

  const role = panel.getByRole("combobox", { name: "Role for Morgan" });
  await role.waitFor();
  await refresh.click();
  await error.waitFor();
  expect(await role.inputValue()).toBe("viewer");
  expect(await panel.innerText()).toContain("No pending requests.");
  await retry.click();
  await expect.poll(() => refresh.isEnabled()).toBe(true);
  expect(await error.count()).toBe(0);
  expect(methods).toEqual(["GET", "GET", "GET", "GET"]);
  expect(writes).toEqual([]);

  // A successful write followed by a failed directory read must only retry the read.
  await role.selectOption("commenter");
  const save = panel.getByRole("button", { name: "Save", exact: true });
  await save.click();
  await error.waitFor();
  expect(writes).toEqual(["POST"]);
  await retry.click();
  await expect.poll(() => refresh.isEnabled()).toBe(true);
  expect(await error.count()).toBe(0);
  expect(await role.inputValue()).toBe("commenter");
  expect(await save.isDisabled()).toBe(true);
  expect(methods).toEqual(Array(6).fill("GET"));
  expect(writes).toEqual(["POST"]);
  expect(errors).toEqual([]);
}, 90_000);

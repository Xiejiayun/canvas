import { expect, it } from "vitest";
import { expectTabFocusInside, openDrawerFixture } from "../test/workspace-browser";

const drawerFixture = `
  import React from "react";
  import { createRoot } from "react-dom/client";
  import "/src/client/styles.css";
  import { ProjectMembersDrawer } from "/src/client/WorkspaceShell.tsx";

  const root = createRoot(document.getElementById("root"));
  root.render(React.createElement(ProjectMembersDrawer, {
    projectId: "project-1", currentActorId: "owner-1", onClose: () => root.unmount(),
  }));
`;

it("retries the members directory in place and preserves a previous snapshot on a failed refresh", async () => {
  const methods: string[] = [];
  const writes: string[] = [];
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const { page, errors } = await openDrawerFixture(drawerFixture, async (page) => {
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

it("keeps member identities and actions separate on narrow screens", async () => {
  const now = "2026-12-01T12:00:00.000Z";
  const member = {
    projectId: "project-1", actorId: "member-1", displayName: "Morgan Taylor",
    email: "morgan.taylor.long.team.address@example.invalid", role: "viewer", createdAt: now, updatedAt: now,
  };
  const request = {
    projectId: "project-1", requestId: "request-1", requesterActorId: "guest-1", displayName: "Alex Smith",
    email: "alex.smith.long.team.address@example.invalid", requestedRole: "commenter", status: "pending", createdAt: now,
  };
  const token = {
    projectId: "project-1", tokenId: "sample-1", name: "Build report for the design team", scope: "read",
    status: "active", createdBy: "owner-1", createdAt: now, expiresAt: "2027-01-01T12:00:00.000Z",
  };
  const methods: string[] = [];
  const { page, errors } = await openDrawerFixture(drawerFixture, async (page) => {
    await page.route("**/api/projects/project-1/**", (route) => {
      methods.push(route.request().method());
      const url = route.request().url();
      if (url.endsWith("/members")) return route.fulfill({ json: { members: [member] } });
      if (url.endsWith("/access-requests")) return route.fulfill({ json: { accessRequests: [request] } });
      if (url.endsWith("/api-tokens")) return route.fulfill({ json: { apiTokens: [token] } });
      return route.fulfill({ status: 404 });
    });
  });
  const drawer = page.getByRole("dialog", { name: "Project members" });
  const button = (name: string) => drawer.getByRole("button", { name, exact: true });
  const content = drawer.locator(".project-members-content");
  const fits = () => content.evaluate((element) => element.scrollWidth <= element.clientWidth);
  const role = drawer.getByLabel("Role for Morgan Taylor");
  await role.waitFor();
  await page.setViewportSize({ width: 568, height: 320 });
  await drawer.getByLabel("Role for Alex Smith").focus();
  await expectTabFocusInside(button("Approve"), ".project-members-content");
  for (const width of [1440, 501, 480, 360, 320]) {
    await page.setViewportSize({ width, height: 568 });
    expect(await fits(), `drawer width ${width}`).toBe(true);
    for (const label of [member.email, request.email, token.name]) {
      const readable = await drawer.getByText(label).evaluate((element) => {
        const identity = element.parentElement!;
        const details = identity.getBoundingClientRect();
        const actions = identity.nextElementSibling!.getBoundingClientRect();
        return Array.from(identity.children).every((line) => line.scrollWidth <= line.clientWidth)
          && (details.right <= actions.left || details.bottom <= actions.top);
      });
      expect(readable, `${label} at ${width}`).toBe(true);
    }
  }

  await button("Refresh members").click({ trial: true });
  await button("Approve").click({ trial: true });
  await button("Decline").click({ trial: true });
  await role.selectOption("editor");
  await role.focus();
  await page.keyboard.press("Tab");
  expect(await button("Save").evaluate((element) => element === document.activeElement)).toBe(true);
  await button("Remove Morgan Taylor").click();
  expect(await fits()).toBe(true);
  await button("Remove").click({ trial: true });
  await button("Cancel").click();
  expect(await role.inputValue()).toBe("editor");
  expect(await button("Remove Morgan Taylor").isVisible()).toBe(true);
  const lifetime = drawer.getByLabel("API token lifetime");
  await lifetime.selectOption("365");
  expect(await lifetime.evaluate((element) => element.clientWidth)).toBeGreaterThan(80);
  await button(`Revoke ${token.name}`).click();
  expect(await fits()).toBe(true);
  await button("Revoke").click({ trial: true });
  await button("Cancel").click();
  expect(await button(`Revoke ${token.name}`).isVisible()).toBe(true);
  expect(methods).toEqual(["GET", "GET", "GET"]);
  expect(errors).toEqual([]);
}, 90_000);

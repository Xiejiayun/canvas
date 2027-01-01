import { expect, it } from "vitest";
import { expectTabFocusInside, openDrawerFixture } from "../test/workspace-browser";

const drawerFixture = `
  import React from "react";
  import { createRoot } from "react-dom/client";
  import "/src/client/styles.css";
  import "/src/client/workspace.css";
  import "/src/client/workspace-theme.css";
  import { ShareLinksDrawer } from "/src/client/share-links.tsx";

  const root = createRoot(document.getElementById("root"));
  root.render(React.createElement(ShareLinksDrawer, {
    projectId: "project-1", boardId: "board-1", boardRevision: 7, canManage: true,
    selected: { artifactId: "A", artifactRevisionId: "r1", title: "W".repeat(100) },
    onClose: () => root.unmount(),
  }));
`;

const link = {
  linkId: "link-1", projectId: "project-1", path: "/share/link-1",
  target: { kind: "artifact_revision", artifactId: "A", revisionId: "r1", revisionNumber: 1, label: "W".repeat(100) },
  audience: "project_members", capabilities: ["view"], status: "active",
  createdBy: { actorId: "owner-1", displayName: "Author" },
  createdAt: "2026-08-01T09:00:00.000Z", expiresAt: "2026-08-08T09:00:00.000Z",
};

it("scrolls from share targets to link controls and keeps the close button reachable", async () => {
  let loads = 0;
  const { page, errors } = await openDrawerFixture(drawerFixture, async (page) => {
    await page.route("**/api/projects/project-1/share-links", (route) => {
      if (route.request().method() === "POST") return route.fulfill({ status: 201, json: { shareLink: link, replayed: false } });
      loads++;
      return route.fulfill({ json: { shareLinks: [link] } });
    });
  });
  const drawer = page.getByRole("complementary", { name: "Secure share links" });
  const button = (name: string) => drawer.getByRole("button", { name, exact: true });
  const visible = (control: typeof drawer) => control.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return [box.top + 2, box.bottom - 2].every((y) => element.contains(document.elementFromPoint(box.left + box.width / 2, y)));
  });
  const create = button("Create link");
  const refresh = button("Refresh share links");
  const close = button("Close share links");
  await button("Revoke").waitFor();
  await page.setViewportSize({ width: 568, height: 320 });
  await drawer.getByText("Create secure link").hover();
  const scroll = await create.evaluate((element) => element.getBoundingClientRect().top - innerHeight / 2);
  await page.mouse.wheel(0, scroll);
  await expect.poll(() => visible(create)).toBe(true);
  await expect.poll(() => visible(refresh)).toBe(true);
  await create.focus();
  await expectTabFocusInside(refresh, ".share-links-body");
  await refresh.click();
  await expect.poll(() => loads).toBe(2);
  await create.click();
  const status = drawer.getByRole("status");
  await status.waitFor();
  expect(await status.textContent()).toBe("Secure read-only link created.");
  expect(await visible(status)).toBe(true);
  expect(await visible(close)).toBe(true);
  await page.setViewportSize({ width: 320, height: 568 });
  await button("Revoke").click();
  await button("Cancel").click();
  expect(await visible(close)).toBe(true);
  expect(await drawer.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.setViewportSize({ width: 320, height: 741 });
  await refresh.focus();
  await expectTabFocusInside(button("Copy"), ".share-link-list");
  await close.click();
  await drawer.waitFor({ state: "detached" });
  expect(errors).toEqual([]);
}, 90_000);

it("skips expired and revoked destinations when tabbing to an active link", async () => {
  const expired = { ...link, linkId: "old", path: "/share/old", status: "expired" };
  const revoked = {
    ...link, linkId: "revoked", path: "/share/revoked", status: "revoked",
    revokedAt: "2026-08-02T09:00:00.000Z", revokedBy: link.createdBy,
  };
  const { page, errors } = await openDrawerFixture(drawerFixture, async (page) => {
    await page.route("**/api/projects/project-1/share-links", (route) =>
      route.fulfill({ json: { shareLinks: [expired, revoked, link] } }));
  });
  const panel = page.getByRole("complementary", { name: "Secure share links" });
  await panel.getByText("3 total", { exact: true }).waitFor();
  const inactive = panel.getByRole("link", { name: "Open", disabled: true });
  const active = panel.getByRole("link", { name: "Open", disabled: false });
  expect(await inactive.count()).toBe(2);
  expect(await inactive.evaluateAll((items) => items.map((item) => item.getAttribute("href")))).toEqual([null, null]);

  await panel.getByRole("button", { name: "Refresh share links" }).focus();
  await page.keyboard.press("Tab");
  expect(await panel.getByRole("button", { name: "Copy", disabled: false }).evaluate((item) => item === document.activeElement)).toBe(true);
  await page.keyboard.press("Tab");
  expect(await active.evaluate((item) => item === document.activeElement)).toBe(true);
  expect(await active.getAttribute("href")).toBe(link.path);
  expect(await active.getAttribute("target")).toBe("_blank");
  expect(await active.getAttribute("rel")).toBe("noopener noreferrer");
  expect(errors).toEqual([]);
}, 90_000);

it.each(["expired", "revoked"] as const)("retires a pending revoke confirmation when refresh reports the link as %s", async (status) => {
  let loads = 0;
  const inactive = status === "revoked"
    ? { ...link, status, revokedAt: "2026-08-02T09:00:00.000Z", revokedBy: link.createdBy }
    : { ...link, status };
  const { page, errors } = await openDrawerFixture(drawerFixture, async (page) => {
    await page.route("**/api/projects/project-1/share-links", (route) => {
      loads++;
      return route.fulfill({ json: { shareLinks: [loads < 3 ? link : inactive] } });
    });
  });
  const panel = page.getByRole("complementary", { name: "Secure share links" });
  const revoke = panel.getByRole("button", { name: "Revoke", exact: true });
  const refresh = panel.getByRole("button", { name: "Refresh share links" });
  const confirmation = panel.getByText("Revoke this link?", { exact: true });
  await revoke.click();
  await confirmation.waitFor();
  await refresh.click();
  await expect.poll(() => loads).toBe(2);
  await expect.poll(() => refresh.isEnabled()).toBe(true);
  expect(await confirmation.isVisible()).toBe(true);

  await refresh.click();
  await panel.getByText(status === "revoked" ? "Revoked" : "Expired", { exact: true }).waitFor();
  expect(await confirmation.count()).toBe(0);
  expect(await revoke.count()).toBe(0);
  expect(await panel.getByRole("button", { name: "Copy" }).isDisabled()).toBe(true);
  expect(await panel.getByRole("link", { name: "Open" }).getAttribute("href")).toBeNull();
  expect(errors).toEqual([]);
}, 90_000);

it("keeps the submitted revoke confirmation in place until the request settles", async () => {
  const other = { ...link, linkId: "link-2", path: "/share/link-2" };
  const revoked = { ...link, status: "revoked", revokedAt: "2026-08-02T09:00:00.000Z", revokedBy: link.createdBy };
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  let writes = 0;
  const { page, errors } = await openDrawerFixture(drawerFixture, async (page) => {
    await page.route("**/api/projects/project-1/share-links", (route) =>
      route.fulfill({ json: { shareLinks: [link, other] } }));
    await page.route("**/api/projects/project-1/share-links/link-1/revoke", async (route) => {
      if (++writes === 1) {
        await pending;
        return route.fulfill({ status: 503, json: { rejection: { message: "Revoke unavailable" } } });
      }
      return route.fulfill({ json: { shareLink: revoked, replayed: false } });
    });
  });
  const cards = page.getByRole("article");
  const first = cards.first();
  const second = cards.nth(1);
  const revoke = first.getByRole("button", { name: "Revoke" });
  const cancel = first.getByRole("button", { name: "Cancel" });
  const switchLink = second.getByRole("button", { name: "Revoke" });
  await revoke.click();
  await cancel.waitFor();
  try {
    await revoke.click();
    await expect.poll(() => writes).toBe(1);
    expect(await revoke.isDisabled()).toBe(true);
    expect(await cancel.isDisabled()).toBe(true);
    expect(await switchLink.isDisabled()).toBe(true);
    expect(await second.getByRole("button", { name: "Copy" }).isEnabled()).toBe(true);
    expect(await second.getByRole("link", { name: "Open" }).getAttribute("href")).toBe(other.path);
  } finally {
    release();
  }

  await page.getByText("Revoke unavailable").waitFor();
  await expect.poll(() => cancel.isEnabled()).toBe(true);
  expect(await switchLink.isEnabled()).toBe(true);
  await revoke.click();
  await first.getByText("Revoked", { exact: true }).waitFor();
  expect(await cancel.count()).toBe(0);
  await switchLink.click();
  await second.getByRole("button", { name: "Cancel" }).click();
  expect(writes).toBe(2);
  expect(errors).toEqual([]);
}, 90_000);

it("ends the loading state on a failed read and keeps known links during retry", async () => {
  const methods: string[] = [];
  const { page, errors } = await openDrawerFixture(drawerFixture, async (page) => {
    await page.route("**/api/projects/project-1/share-links", (route) => {
      methods.push(route.request().method());
      return methods.length % 2 === 1
        ? route.fulfill({ status: 503, json: { rejection: { message: "Share service offline" } } })
        : route.fulfill({ json: { shareLinks: [link] } });
    });
  });
  const panel = page.getByRole("complementary", { name: "Secure share links" });
  const retry = panel.getByRole("button", { name: "Retry loading share links" });
  const expiry = panel.getByLabel("Share link expiry");
  const message = panel.getByText("Share service offline");
  await message.waitFor();
  expect(await panel.innerText()).not.toContain("Loading");
  expect(await panel.getByText("No links yet").count()).toBe(0);
  expect(await panel.getByRole("alert").textContent()).toContain("Share service offline");
  await expiry.selectOption("24");
  await retry.click();
  const revoke = panel.getByRole("button", { name: "Revoke" });
  await revoke.waitFor();
  expect(await expiry.inputValue()).toBe("24");
  expect(await message.count()).toBe(0);

  await panel.getByRole("button", { name: "Refresh share links" }).click();
  await message.waitFor();
  expect(await revoke.isVisible()).toBe(true);
  await retry.click();
  await panel.getByText("1 total").waitFor();
  await expect.poll(() => panel.getByRole("button", { name: "Refresh share links" }).isEnabled()).toBe(true);
  expect(await message.count()).toBe(0);
  expect(methods).toEqual(["GET", "GET", "GET", "GET"]);
  expect(errors).toEqual([]);
}, 90_000);

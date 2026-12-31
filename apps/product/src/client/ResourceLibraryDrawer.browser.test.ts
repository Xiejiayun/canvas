import { expect, it } from "vitest";
import { openDrawerFixture } from "../test/workspace-browser";

async function openLibrary(fail = false) {
  const { page, errors } = await openDrawerFixture(`
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { ResourceLibraryDrawer } from "/src/client/ResourceLibraryDrawer.tsx";
    import "/src/client/styles.css";

    const common = { documentSupport: "editable", capabilities: { read: true, place: true, fork: true, pin: true } };
    const resource = (id, head) => ({ ...common, artifactId: id, name: "Resource " + id, kind: "blank",
      headRevisionId: id + head, revisionNumber: head, placements: [] });
    const version = (id, n) => ({ ...common, revisionId: id + n, revisionNumber: n, status: "kept", createdAt: "2026-01-01" });
    window.reads = [];
    window.head = 3;
    window.oldList = Promise.withResolvers();
    window.oldVersions = Promise.withResolvers();
    let failList = ${fail}, failVersions = ${fail};
    const api = {
      async list(cursor) {
        const head = window.head;
        window.reads.push("list:" + (cursor ?? "first"));
        if (failList) { failList = false; throw new Error("List unavailable"); }
        if (cursor === "page3") await window.oldList.promise;
        if (cursor) return { items: [resource("B", head), resource(cursor === "page3" ? "C" : "D", head)] };
        return { items: [resource("A", head), resource("B", head)], nextCursor: "page" + head };
      },
      async revisions(id, cursor) {
        const head = window.head;
        window.reads.push(id + ":" + (cursor ?? "first"));
        if (failVersions) { failVersions = false; throw new Error("Versions unavailable"); }
        if (cursor === "rev3") await window.oldVersions.promise;
        if (cursor) return { items: [version(id, head), version(id, head - 1)] };
        return { items: [version(id, head)], nextCursor: "rev" + head };
      },
      revisionUrl: () => undefined,
    };
    createRoot(document.getElementById("root")).render(React.createElement(ResourceLibraryDrawer, {
      api, boardRevision: 1, readOnly: false, busy: false,
    }));
  `);
  const panel = page.getByLabel("Project resource library");
  const button = (name: string) => panel.getByRole("button", { name, exact: true });
  const refresh = button("Refresh resource library");
  const more = button("Load more resources");
  const versions = button("Load more versions");
  return { page, panel, button, refresh, more, versions, errors };
}

it("discards previous resource and version pages and retains the refreshed cursors", async () => {
  const { page, panel, button, more, versions, refresh, errors } = await openLibrary();
  await button("Place v3").waitFor();
  await more.click();
  await page.evaluate("window.head = 4");
  await refresh.click();
  await button("Place v4").waitFor();
  await page.evaluate("window.oldList.resolve()");
  expect(await page.evaluate("window.reads")).toEqual(["list:first", "A:first", "list:page3", "list:first", "A:first"]);
  await more.click();
  const names = panel.locator(".resource-library-list strong");
  await expect.poll(() => names.allTextContents()).toEqual(["Resource A", "Resource B", "Resource D"]);

  await page.evaluate("window.head = 3");
  await refresh.click();
  await button("Place v3").waitFor();
  await versions.click();
  await page.evaluate("window.head = 4");
  await refresh.click();
  await button("Place v4").waitFor();
  await page.evaluate("window.oldVersions.resolve()");
  await versions.click();
  const rows = panel.locator(".resource-version-row strong");
  await expect.poll(() => rows.allTextContents()).toEqual(["v4", "v3"]);
  expect(await page.evaluate("window.reads.slice(-2)")).toEqual(["A:first", "A:rev4"]);
  expect(errors).toEqual([]);
}, 90_000);

it("ends failed loads, recovers on refresh and ignores a previous resource's late failure", async () => {
  const { page, panel, button, versions, errors } = await openLibrary(true);
  await panel.getByText("List unavailable").waitFor();
  expect(await panel.innerText()).not.toContain("Loading resources");
  await button("Retry loading resources").click();
  await panel.getByText("Versions unavailable").waitFor();
  expect(await panel.innerText()).not.toContain("Loading versions");
  await button("Retry loading versions").click();
  await button("Place v3").waitFor();
  expect(await page.evaluate("window.reads")).toEqual(["list:first", "list:first", "A:first", "A:first"]);
  await versions.click();
  await panel.getByRole("button", { name: /Resource B/ }).click();
  await button("Place v3").waitFor();
  expect(await versions.isEnabled()).toBe(true);
  await page.evaluate("window.oldVersions.reject(new Error('Stale failure'))");
  await expect.poll(() => page.evaluate("window.reads.at(-1)")).toBe("B:first");
  expect(await panel.getByRole("status").count()).toBe(0);
  await versions.click();
  await panel.getByText("Stale failure").waitFor();
  expect(await versions.isEnabled()).toBe(true);
  await page.evaluate("window.oldVersions = Promise.withResolvers(); window.oldVersions.resolve()");
  await versions.click();
  await expect.poll(() => panel.locator(".resource-version-row strong").allTextContents()).toEqual(["v3", "v2"]);
  expect(await panel.getByRole("status").count()).toBe(0);
  expect(errors).toEqual([]);
}, 90_000);

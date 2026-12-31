import { expect, it } from "vitest";
import { openDrawerFixture } from "../test/workspace-browser";

async function openLibrary({ fail = false, focus = false, scene = false, placementTitle = "Resource A" } = {}) {
  const { page, errors } = await openDrawerFixture(`
    import React from "react";
    import { createRoot } from "react-dom/client";
    import "/src/client/styles.css";
    import "/src/client/workspace.css";
    import "/src/client/workspace-theme.css";
    import { ResourceLibraryDrawer } from "/src/client/ResourceLibraryDrawer.tsx";

    const common = { documentSupport: "editable", capabilities: { read: true, place: true, fork: true, pin: true } };
    const resource = (id, head) => ({ ...common, artifactId: id, name: "Resource " + id, kind: ${scene} ? "scene" : "blank",
      headRevisionId: id + head, revisionNumber: head, placements: [] });
    const version = (id, n) => ({ ...common, revisionId: id + n, revisionNumber: n, status: "kept", createdAt: "2026-01-01" });
    window.reads = [];
    window.head = 3;
    window.oldList = Promise.withResolvers();
    window.oldVersions = Promise.withResolvers();
    window.lookup = Promise.withResolvers();
    window.previews = [];
    window.presented = [];
    window.posters = [];
    window.cameras = Promise.withResolvers();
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
      async preview(source) {
        const pending = Promise.withResolvers();
        window.previews.push({ source, ...pending });
        await pending.promise;
        return source;
      },
      async readRevision(source) {
        window.reads.push("views:" + source.revisionId);
        if (source.artifactId === "B") await window.cameras.promise;
        const views = { default: { name: "Home" }, angle: { name: "Angle " + source.revisionId } };
        return { document: { kind: "scene", content: { scene: { views } } } };
      },
      async readResource(source) {
        window.reads.push("lookup:" + source.revisionId);
        await window.lookup.promise;
        return { item: resource(source.artifactId, window.head), readRevision: () => api.readRevision(source) };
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
    const root = createRoot(document.getElementById("root"));
    root.render(React.createElement(ResourceLibraryDrawer, {
      api, boardRevision: 1, readOnly: false, busy: false,
      selected: ${scene} ? { boardElementId: "placement", artifactId: "A", artifactRevisionId: "A3", title: ${JSON.stringify(placementTitle)}, version: 3 } : undefined,
      onClose: () => root.unmount(),
      onPreview: (prototype) => window.presented.push(prototype.revisionId),
      onSceneToPoster: async (source) => window.posters.push(source),
      focusRequest: ${focus} ? { artifactId: "C", revisionId: "C2", key: 1 } : undefined,
    }));
  `);
  const panel = page.getByLabel("Project resource library");
  const button = (name: string) => panel.getByRole("button", { name, exact: true });
  const refresh = button("Refresh resource library");
  const more = button("Load more resources");
  const versions = button("Load more versions");
  return { page, panel, button, refresh, more, versions, errors };
}

it("keeps resource controls reachable by wheel and keyboard on short screens", async () => {
  const { page, panel, button, errors } = await openLibrary({ scene: true, placementTitle: "W".repeat(220) });
  const camera = panel.getByRole("combobox", { name: "场景视角" });
  const row = panel.getByRole("button", { name: /Resource A/ });
  const remove = button("Remove from canvas");
  const close = button("Close resource library");
  const visible = (control: typeof remove) => control.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return [box.top + 2, box.bottom - 2].every((y) => element.contains(document.elementFromPoint(box.left + box.width / 2, y)));
  });
  await camera.waitFor();
  for (const viewport of [{ width: 568, height: 320 }, { width: 844, height: 390 }, { width: 320, height: 568 }, { width: 320, height: 681 }]) {
    await page.setViewportSize(viewport);
    await close.hover();
    await page.mouse.wheel(0, 1200);
    await expect.poll(() => visible(remove)).toBe(true);
    await expect.poll(() => visible(panel.locator("footer"))).toBe(true);
    expect(await visible(close)).toBe(true);
    await remove.click({ trial: true });
    await button("Fork v3").focus();
    await page.keyboard.press("Tab");
    expect(await camera.evaluate((element) => element === document.activeElement)).toBe(true);
    await expect.poll(() => visible(camera)).toBe(true);
    await row.scrollIntoViewIfNeeded();
    expect(await visible(row)).toBe(true);
    expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  }
  expect(errors).toEqual([]);
}, 90_000);

it("ignores a preview delivered after the drawer has closed", async () => {
  const { page, panel, button, errors } = await openLibrary();
  await button("Preview").click();
  await expect.poll(() => page.evaluate("window.previews[0]?.source.revisionId")).toBe("A3");
  await button("Close resource library").click();
  await panel.waitFor({ state: "detached" });
  await page.evaluate("window.previews[0].resolve()");
  expect(await page.evaluate("window.presented")).toEqual([]);
  expect(errors).toEqual([]);
}, 90_000);

it("keeps a preview request on its resource and revision without blocking a new choice", async () => {
  const { page, panel, button, versions, errors } = await openLibrary();
  const preview = button("Preview");
  await preview.click();
  await panel.getByRole("button", { name: /Resource B/ }).click();
  await button("Place v3").waitFor();
  expect(await preview.isEnabled()).toBe(true);
  await preview.click();
  await page.evaluate("window.previews[0].resolve()");
  expect(await page.evaluate("window.presented")).toEqual([]);
  expect(await preview.isDisabled()).toBe(true);
  await page.evaluate("window.oldVersions.resolve()");
  await versions.click();
  await panel.getByRole("button", { name: /^v2 kept/ }).click();
  await button("Place v2").waitFor();
  expect(await preview.isEnabled()).toBe(true);
  await preview.click();
  await page.evaluate("window.previews[1].reject(new Error('Old revision failure'))");
  expect(await preview.isDisabled()).toBe(true);
  expect(await panel.innerText()).not.toContain("Old revision failure");
  await page.evaluate("window.previews[2].reject(new Error('Current preview unavailable'))");
  await panel.getByText("Current preview unavailable").waitFor();
  await preview.click();
  await panel.getByText("Loading preview…").waitFor();
  expect(await panel.innerText()).not.toContain("Current preview unavailable");
  await page.evaluate("window.previews[3].resolve()");
  await expect.poll(() => page.evaluate("window.presented")).toEqual(["B2"]);
  await expect.poll(() => preview.isEnabled()).toBe(true);
  expect(await page.evaluate("window.previews.map(item => item.source.revisionId)")).toEqual(["A3", "B3", "B2", "B2"]);
  expect(errors).toEqual([]);
}, 90_000);

it("waits for the current scene's cameras and scopes the chosen view to one revision", async () => {
  const { page, panel, button, versions, errors } = await openLibrary({ scene: true });
  const camera = panel.getByRole("combobox", { name: "场景视角" });
  const poster = button("Create Poster from v3");
  await camera.selectOption("angle");
  await panel.getByRole("button", { name: /Resource B/ }).click();
  await expect.poll(() => page.evaluate("window.reads.at(-1)")).toBe("views:B3");
  expect(await poster.isDisabled()).toBe(true);
  await page.evaluate("window.cameras.reject(new Error('Cameras unavailable'))");
  await panel.getByText("Cameras unavailable").waitFor();
  expect(await poster.isDisabled()).toBe(true);
  expect(await page.evaluate("window.posters")).toEqual([]);
  await page.evaluate("window.cameras = Promise.withResolvers(); window.cameras.resolve()");
  await button("Retry camera views").click();
  await camera.waitFor();
  expect(await page.evaluate("window.reads.slice(-2)")).toEqual(["views:B3", "views:B3"]);
  expect(await camera.inputValue()).toBe("default");
  await camera.selectOption("angle");
  await page.evaluate("window.oldVersions.resolve()");
  await versions.click();
  await page.evaluate("window.cameras = Promise.withResolvers()");
  await panel.getByRole("button", { name: /^v2 kept/ }).click();
  await button("Create Poster from v2").waitFor();
  await expect.poll(() => page.evaluate("window.reads.at(-1)")).toBe("views:B2");
  await page.evaluate("window.cameras.reject(new Error('Older camera unavailable'))");
  await panel.getByText("Older camera unavailable").waitFor();
  await page.evaluate("window.cameras = Promise.withResolvers(); window.cameras.resolve()");
  await button("Retry camera views").click();
  await camera.waitFor();
  expect(await page.evaluate("window.reads.slice(-2)")).toEqual(["views:B2", "views:B2"]);
  expect(await camera.inputValue()).toBe("default");
  await camera.selectOption("angle");
  await button("Create Poster from v2").click();
  expect(await page.evaluate("window.posters")).toEqual([{ artifactId: "B", revisionId: "B2", viewId: "angle" }]);
  expect(errors).toEqual([]);
}, 90_000);

it("opens the requested history outside the first page without reading another resource's versions", async () => {
  const { page, panel, button, refresh, more, errors } = await openLibrary({ focus: true });
  await more.waitFor();
  await expect.poll(() => page.evaluate("window.reads")).toEqual(["list:first", "lookup:C2"]);
  expect(await panel.locator(".resource-library-actions").count()).toBe(0);
  await page.evaluate("window.lookup.resolve()");
  await button("Place v3").waitFor();
  const title = panel.locator(".resource-library-detail header strong");
  expect(await title.innerText()).toBe("Resource C");
  await refresh.click();
  await expect.poll(() => page.evaluate("window.reads")).toEqual([
    "list:first", "lookup:C2", "C:first", "list:first", "lookup:C2", "C:first",
  ]);
  expect(await title.innerText()).toBe("Resource C");
  await page.evaluate("window.oldList.resolve()");
  await more.click();
  await more.waitFor({ state: "detached" });
  expect(await panel.getByRole("button", { name: /Resource C/ }).count()).toBe(1);
  await panel.getByRole("button", { name: /Resource B/ }).click();
  await refresh.click();
  await expect.poll(() => title.innerText()).toBe("Resource B");
  expect(errors).toEqual([]);
}, 90_000);

it("never substitutes a different resource for a failed or superseded history lookup", async () => {
  const { page, panel, more, refresh, errors } = await openLibrary({ focus: true });
  await more.waitFor();
  await expect.poll(() => page.evaluate("window.reads.at(-1)")).toBe("lookup:C2");
  await page.evaluate("window.lookup.reject(new Error('Missing resource'))");
  await panel.getByText("Missing resource").waitFor();
  expect(await panel.locator(".resource-library-actions").count()).toBe(0);
  await page.evaluate("window.lookup = Promise.withResolvers()");
  await refresh.click();
  await expect.poll(() => page.evaluate("window.reads.length")).toBe(4);
  await panel.getByRole("button", { name: /Resource A/ }).click();
  await page.evaluate("window.lookup.resolve()");
  await expect.poll(() => page.evaluate("window.reads.at(-1)")).toBe("A:first");
  expect(await panel.locator(".resource-library-detail header strong").innerText()).toBe("Resource A");
  expect(await panel.getByRole("status").count()).toBe(0);
  expect(errors).toEqual([]);
}, 90_000);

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
  const { page, panel, button, versions, errors } = await openLibrary({ fail: true });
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

import { expect, it } from "vitest";
import { openWorkspaceFixture } from "../test/workspace-browser";

async function openWorkspace(holdReads = false) {
  const fixture = `
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import { App } from "/src/client/App.tsx";
    import { createFixtureProductAdapter, ProductApiError } from "/src/client/product-adapter.ts";
    import "/src/client/styles.css";
    const store = createFixtureProductAdapter();
    let context = await store.loadProjectContext();
    const snapshot = () => ({
      projectId: context.projectId, boardRevision: context.revisionNumber, contextRevisionId: context.id,
      projectName: "Memory test", intent: "", prototypes: [], conversations: []
    });
    window.saves = [];
    window.reads = 0;
    const adapter = {
      ...store,
      async loadWorkspace() { return snapshot(); },
      async loadProjectContext() {
        window.reads++;
        if (${holdReads}) {
          const fail = await new Promise(resolve => { window.finishRead = resolve; });
          if (fail) throw new Error("Memory unavailable");
        }
        return context;
      },
      async saveProjectContext(request) {
        window.saves.push(request);
        const conflict = await new Promise(resolve => { window.finishSave = resolve; });
        context = await store.saveProjectContext(conflict ? { ...request, projectGoals: ["Another editor"] } : request);
        if (conflict) throw new ProductApiError("Stale revision", 409, "conflict");
        return context;
      }
    };
    const root = createRoot(document.getElementById("root"));
    window.renderRole = (role) => {
      const actor = { actorId: "memory-user", email: "member@example.invalid", displayName: "Member" };
      const capabilities = { read: true, edit: role === "owner" || role === "editor", comment: role !== "viewer", manageMembers: role === "owner" };
      const initialWorkspaceAccess = { actor, projectId: context.projectId, role, capabilities };
      flushSync(() => root.render(React.createElement(App, { adapter, initialSnapshot: snapshot(), initialWorkspaceAccess })));
    };
    window.renderRole("owner");
  `;
  const { page, menu, errors } = await openWorkspaceFixture(fixture);
  const drawer = page.getByRole("dialog", { name: "Project memory" });
  const goals = drawer.locator('[name="project-goals"]');
  const open = async () => {
    await menu.click();
    await page.getByRole("button", { name: "Project Memory", exact: true }).click();
    await drawer.waitFor();
    if (!holdReads) await goals.waitFor();
  };
  await open();
  return { page, drawer, goals, open, errors, save: drawer.getByRole("button", { name: "Save revision" }) };
}

it("protects the draft when Project Memory becomes read-only and allows editing again after access returns", async () => {
  const { page, drawer, goals, errors, save } = await openWorkspace();
  const role = (name: string) => page.evaluate("window.renderRole(" + JSON.stringify(name) + ")");
  const add = drawer.getByRole("button", { name: "Add rationale" });
  await role("viewer");
  expect(await goals.isEditable()).toBe(false);
  expect(await drawer.getByRole("button", { name: "Reload" }).isEnabled()).toBe(true);
  expect(await add.isDisabled()).toBe(true);
  await role("editor");
  await goals.fill("Keep this draft");
  await add.click();
  await drawer.getByLabel("Rationale topic").fill("Clarity");
  await drawer.getByLabel("Rationale", { exact: true }).fill("Use plain language");
  expect(await save.isEnabled()).toBe(true);
  await role("commenter");
  expect(await drawer.getByText(/Project Memory is read-only/).isVisible()).toBe(true);
  expect(await drawer.locator("input:read-write, textarea:read-write, input[type=checkbox]:enabled").count()).toBe(0);
  expect(await drawer.getByRole("button", { name: "Remove Clarity" }).isDisabled()).toBe(true);
  expect(await add.isDisabled()).toBe(true);
  expect(await save.isDisabled()).toBe(true);
  await goals.press("x");
  expect(await goals.inputValue()).toBe("Keep this draft");
  await drawer.locator("form").evaluate((form: HTMLFormElement) => form.requestSubmit());
  expect(await page.evaluate("window.saves")).toEqual([]);
  await role("owner");
  expect(await goals.isEditable()).toBe(true);
  expect(await goals.inputValue()).toBe("Keep this draft");
  expect(await drawer.getByLabel("Rationale topic").inputValue()).toBe("Clarity");
  expect(await add.isEnabled()).toBe(true);
  expect(await save.isEnabled()).toBe(true);
  expect(errors).toEqual([]);
}, 90_000);

it("shares a pending read across drawer opens and only offers retry after failure", async () => {
  const { page, drawer, goals, open, save, errors } = await openWorkspace(true);
  const retry = drawer.getByRole("button", { name: "Retry" });
  const reads = () => page.evaluate("window.reads");
  expect(await reads()).toBe(1);
  expect(await retry.count()).toBe(0);
  await drawer.getByRole("button", { name: "Close Project Memory" }).click();
  await open();
  expect(await reads()).toBe(1);
  await page.evaluate("window.finishRead(true)");
  await retry.waitFor();
  expect(await drawer.getByRole("alert").innerText()).toContain("Memory unavailable");
  expect(await drawer.innerText()).not.toContain("Loading");
  await retry.click();
  await expect.poll(reads).toBe(2);
  expect(await retry.count()).toBe(0);
  await page.evaluate("window.finishRead(false)");
  await goals.fill("First edit");
  await save.click();
  await drawer.getByRole("button", { name: "Saving" }).waitFor();
  await goals.fill("Later edit");
  expect(await drawer.locator('button[type="submit"]').isDisabled()).toBe(true);
  await page.evaluate("window.finishSave(false)");
  await drawer.getByText(/revision 2 ·/).waitFor();
  expect(await goals.inputValue()).toBe("Later edit");
  expect(await save.isEnabled()).toBe(true);
  expect(await reads()).toBe(2);
  expect(await errors).toEqual([]);
}, 90_000);

it("keeps changes made during a save and protects the draft when another revision wins", async () => {
  const { page, drawer, goals, errors, save } = await openWorkspace();
  await goals.fill("First change");
  await save.click();
  await drawer.getByRole("button", { name: "Saving" }).waitFor();
  await goals.fill("Later change");
  await page.evaluate("window.finishSave(false)");
  await drawer.getByText(/revision 2 ·/).waitFor();
  expect(await goals.inputValue()).toBe("Later change");
  expect(await save.isEnabled()).toBe(true);
  await save.click();
  await drawer.getByRole("button", { name: "Saving" }).waitFor();
  await page.evaluate("window.finishSave(true)");
  await drawer.getByText(/revision 3 ·/).waitFor();
  expect(await goals.inputValue()).toBe("Later change");
  expect(await save.isDisabled()).toBe(true);
  expect(await drawer.getByRole("alert").innerText()).toMatch(/copy/i);
  expect(await page.evaluate("window.saves")).toMatchObject([
    { expectedRevisionNumber: 1, expectedBoardRevision: 1, projectGoals: ["First change"] },
    { expectedRevisionNumber: 2, expectedBoardRevision: 2, projectGoals: ["Later change"] },
  ]);
  const reset = drawer.getByRole("button", { name: /Reset/ });
  page.once("dialog", dialog => dialog.dismiss());
  await reset.click();
  expect(await goals.inputValue()).toBe("Later change");
  page.once("dialog", dialog => dialog.accept());
  await reset.click();
  expect(await goals.inputValue()).toBe("Another editor");
  expect(await save.isDisabled()).toBe(true);
  expect(errors).toEqual([]);
}, 90_000);

it("retains Project Memory across drawer changes and warns before leaving with a draft", async () => {
  const { page, drawer, goals, open, errors, save } = await openWorkspace();
  await goals.fill("Keep this goal");
  await drawer.getByRole("button", { name: "Close Project Memory" }).click();
  expect(await drawer.isVisible()).toBe(false);
  await open();
  expect(await goals.inputValue()).toBe("Keep this goal");
  await page.getByRole("button", { name: "Comments", exact: true }).click();
  expect(await drawer.isVisible()).toBe(false);
  const home = page.getByRole("button", { name: "Back to sessions" });
  const confirmations: string[] = [];
  page.on("dialog", async dialog => { confirmations.push(dialog.message()); await dialog.dismiss(); });
  await home.click();
  expect(confirmations).toEqual([expect.stringMatching(/unsaved project memory/i)]);
  await open();
  expect(await goals.inputValue()).toBe("Keep this goal");
  await save.click();
  await drawer.getByRole("button", { name: "Saving" }).waitFor();
  await page.evaluate("window.finishSave(false)");
  await drawer.getByText(/revision 2 ·/).waitFor();
  expect(await save.isDisabled()).toBe(true);
  await home.click();
  await home.waitFor({ state: "detached" });
  expect(confirmations).toHaveLength(1);
  expect(errors).toEqual([]);
}, 90_000);

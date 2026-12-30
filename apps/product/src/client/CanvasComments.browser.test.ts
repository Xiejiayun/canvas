import type { Locator, Route } from "playwright";
import { expect, it } from "vitest";
import { openWorkspaceFixture } from "../test/workspace-browser";

const fixture = `
  import React from "react";
  import { createRoot } from "react-dom/client";
  import { App } from "/src/client/App.tsx";
  import { createFixtureProductAdapter } from "/src/client/product-adapter.ts";
  import "/src/client/styles.css";
  const initialSnapshot = { projectId: "project-demo", projectName: "Review", intent: "", boardRevision: 1, prototypes: [], conversations: [] };
  createRoot(document.getElementById("root")).render(React.createElement(App, { initialSnapshot, adapter: createFixtureProductAdapter() }));
`;

const actor = { actorId: "alice", displayName: "Alice" };
const now = "2026-12-25T08:00:00.000Z";
function thread(threadId: string, body: string, x = 100) {
  return {
    threadId, createdBy: actor, status: "open", anchor: { kind: "coordinate", x, y: 50 },
    orphaned: false, updatedAt: now, createdAt: now,
    messages: [{ author: actor, body, createdAt: now, messageId: `message-${threadId}` }],
  };
}

async function openComments(handleList?: (route: Route) => Promise<void>) {
  const first = thread("a", "First point");
  const second = thread("b", "Second point", 280);
  // Keep the HTTP response pending while the user edits or switches panels.
  let pending: Route | undefined;
  const { page, errors } = await openWorkspaceFixture(fixture, async browser => {
    await browser.route(/\/comments(?:[/?]|$)/, async route => {
      if (route.request().method() === "GET") {
        if (handleList) return handleList(route);
        await route.fulfill({ json: { comments: [first, second] } });
      } else {
        pending = route;
      }
    });
  });
  const open = page.getByRole("button", { name: "Comments", exact: true });
  await open.click();
  const drawer = page.getByRole("dialog", { name: "Canvas comments" });
  const reply = drawer.getByLabel("Reply to comment");
  const post = drawer.getByRole("button", { name: "Reply", exact: true });
  const create = drawer.getByLabel("New comment", { exact: true });
  const select = (body: string) => drawer.getByRole("button", { name: new RegExp(body) }).click();
  const respond = async (comment: object | undefined, body?: string) => {
    await expect.poll(() => pending !== undefined).toBe(true);
    const request = pending!;
    pending = undefined;
    if (body !== undefined) expect(request.request().postDataJSON()).toMatchObject({ body });
    await request.fulfill(comment === undefined
      ? { status: 409, json: { rejection: { message: "Please refresh." } } }
      : { json: { comment, replayed: false } });
    await drawer.locator('[aria-label="Refresh comments"]:enabled').waitFor();
    return request.request();
  };
  if (handleList) await drawer.waitFor();
  else await reply.waitFor();
  return { page, drawer, first, second, open, reply, post, create, select, respond, errors };
}

it("combines a late initial list with discussions saved while the request was in flight", async () => {
  let pending: Route | undefined;
  const { page, drawer, first, reply, post, create, respond, errors } = await openComments(async route => { pending = route; });
  await expect.poll(() => pending !== undefined).toBe(true);
  await drawer.getByRole("button", { name: "Place comment" }).click();
  await page.locator(".placing-comment").waitFor();
  await page.mouse.click(850, 520);
  await create.fill("New point");
  await drawer.getByRole("button", { name: "Post comment" }).click();
  const created = thread("new", "New point");
  await respond(created, "New point");
  await reply.fill("First reply");
  await post.click();
  await respond({ ...created, messages: [...created.messages, { ...created.messages[0], messageId: "r", body: "First reply" }] }, "First reply");
  await reply.fill("Next reply");
  await pending!.fulfill({ json: { comments: [first] } });
  await drawer.getByRole("button", { name: /First point/ }).waitFor();
  expect(await drawer.locator(".comment-thread-list button").count()).toBe(2);
  expect(await drawer.locator('[aria-pressed="true"] strong').textContent()).toBe("First reply");
  expect(await reply.inputValue()).toBe("Next reply");
  expect(errors).toEqual([]);
}, 90_000);

it("ends initial loading on failure and retries without reloading the workspace", async () => {
  let reads = 0;
  const { drawer, reply, errors } = await openComments(async route => {
    if (++reads === 1) return route.fulfill({ status: 503, json: { rejection: { message: "Discussions offline" } } });
    await route.fulfill({ json: { comments: [thread("a", "Retry succeeded")] } });
  });
  await drawer.getByRole("alert").waitFor();
  expect(await drawer.innerText()).toContain("Discussions offline");
  expect(await drawer.getByText(/^Loading (comments|discussions)/i).count()).toBe(0);
  expect(await drawer.locator(".comments-loading").count()).toBe(0);
  await drawer.getByRole("button", { name: "Retry loading comments" }).click();
  await reply.waitFor();
  expect(await drawer.innerText()).toContain("Retry succeeded");
  expect(await drawer.getByRole("alert").count()).toBe(0);
  expect(reads).toBe(2);
  expect(errors).toEqual([]);
}, 90_000);

it("keeps the manual refresh when a slower automatic read fails", async () => {
  let initial: Route | undefined;
  const { page, drawer, reply, errors } = await openComments(async route => {
    if (!initial) { initial = route; return; }
    await route.fulfill({ json: { comments: [thread("current", "Fresh discussion")] } });
  });
  await expect.poll(() => initial !== undefined).toBe(true);
  await drawer.getByLabel("Refresh comments").click();
  await reply.fill("Still here");
  await initial!.fulfill({ status: 503, json: { rejection: { message: "Earlier request failed" } } });
  await (await initial!.request().response())?.finished();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(await drawer.getByRole("alert").count()).toBe(0);
  expect(await drawer.innerText()).toContain("Fresh discussion");
  expect(await reply.inputValue()).toBe("Still here");
  expect(errors).toEqual([]);
}, 90_000);

it("clears only the reply acknowledged by its request and keeps drafts through failures and drawer changes", async () => {
  const { page, drawer, first, second, open, reply, post, select, respond, errors } = await openComments();
  await reply.fill("Sent reply");
  await post.click();
  await reply.fill("Later reply");
  await respond(first, "Sent reply");
  expect(await reply.inputValue()).toBe("Later reply");
  await post.click();
  await respond(undefined, "Later reply");
  await drawer.getByRole("alert").waitFor();
  await select("Second point");
  await drawer.getByRole("button", { name: "Resolve", exact: true }).click();
  await respond({ ...second, status: "resolved", resolvedAt: now, resolvedBy: actor });
  await select("First point");
  expect(await reply.inputValue()).toBe("Later reply");
  await drawer.getByLabel("Close comments").click();
  const warnings: string[] = [];
  page.on("dialog", async dialog => { warnings.push(dialog.message()); await dialog.dismiss(); });
  await page.getByLabel("Back to sessions").click();
  expect(warnings).toEqual([expect.stringMatching(/unsaved comment/i)]);
  await open.click();
  expect(await reply.inputValue()).toBe("Later reply");
  await post.click();
  await reply.fill("");
  await reply.fill("Later reply");
  await respond(first, "Later reply");
  expect(await reply.inputValue()).toBe("Later reply");
  await post.click();
  await respond(first, "Later reply");
  expect(await reply.inputValue()).toBe("");
  await page.getByLabel("Back to sessions").click();
  await open.waitFor({ state: "detached" });
  expect(warnings).toHaveLength(1);
  expect(errors).toEqual([]);
}, 90_000);

it("applies late replies and status changes without moving the active discussion", async () => {
  const { page, drawer, first, second, reply, post, select, respond, errors } = await openComments();
  const selected = drawer.locator('[aria-pressed="true"] strong');
  await reply.fill("For the first point");
  await post.click();
  await select("Second point");
  await reply.fill("For the second point");
  await respond({ ...first, messages: [...first.messages, { ...first.messages[0], messageId: "r", body: "For the first point" }] }, "For the first point");
  expect(await selected.textContent()).toBe("Second point");
  expect(await reply.inputValue()).toBe("For the second point");
  await post.click();
  const request = await respond(second, "For the second point");
  expect(new URL(request.url()).pathname).toMatch(/\/comments\/b\/replies$/);
  await drawer.getByRole("button", { name: "Resolve", exact: true }).click();
  await drawer.getByLabel("Close comments").click();
  await page.locator('[data-id="comment:a"]').getByRole("button", { name: /Open comment/ }).click();
  await respond({ ...second, status: "resolved", resolvedAt: now, resolvedBy: actor });
  expect(await selected.textContent()).toBe("For the first point");
  expect(await drawer.getByRole("button", { name: /Second point/ }).textContent()).toContain("resolved");
  expect(await drawer.locator(".comment-message-list").textContent()).toContain("For the first point");
  expect(await drawer.getByRole("button", { name: "Resolve", exact: true }).isVisible()).toBe(true);
  expect(errors).toEqual([]);
}, 90_000);

it("selects a newly created comment only when the user has not chosen a thread since posting", async () => {
  const { page, drawer, create, select, respond, errors } = await openComments();
  const selected = drawer.locator('[aria-pressed="true"] strong');
  const postAt = async (x: number, body: string) => {
    await drawer.getByRole("button", { name: "Place comment" }).click();
    await page.locator(".placing-comment").waitFor();
    await page.mouse.click(x, 520);
    await create.fill(body);
    await drawer.getByRole("button", { name: "Post comment" }).click();
  };
  await postAt(850, "Keep reading");
  await select("Second point");
  await select("First point");
  await respond(thread("new", "Keep reading", 510));
  expect(await selected.textContent()).toBe("First point");
  await postAt(960, "Select on success");
  await respond(thread("next", "Select on success", 610));
  expect(await selected.textContent()).toBe("Select on success");
  expect(errors).toEqual([]);
}, 90_000);

it("makes room for placement on a phone and restores the drawer on cancel, Escape or a canvas tap", async () => {
  const { page, drawer, reply, create, respond, errors } = await openComments();
  await page.setViewportSize({ width: 390, height: 844 });
  const place = drawer.getByRole("button", { name: "Place comment" });
  const cancel = page.getByRole("button", { name: "Cancel comment placement" });
  await reply.fill("Still editing");
  await place.click();
  await page.locator(".placing-comment").waitFor();
  expect(await drawer.isVisible()).toBe(false);
  await cancel.click();
  expect(await reply.inputValue()).toBe("Still editing");
  await drawer.getByLabel("Close comments").click();
  await page.keyboard.press("c");
  await cancel.waitFor();
  await page.keyboard.press("Escape");
  await place.waitFor();
  expect(await reply.inputValue()).toBe("Still editing");
  await place.click();
  await cancel.waitFor();
  const point = { x: 195, y: 420 };
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.matches(".react-flow__pane"), point)).toBe(true);
  await page.mouse.click(point.x, point.y);
  await create.fill("On the canvas");
  expect(await cancel.isVisible()).toBe(false);
  await drawer.getByRole("button", { name: "Post comment" }).click();
  const request = await respond(thread("new", "On the canvas"), "On the canvas");
  expect(request.postDataJSON().anchor).toMatchObject({ kind: "coordinate", x: expect.any(Number), y: expect.any(Number) });
  await drawer.getByRole("button", { name: /First point/ }).click();
  expect(await reply.inputValue()).toBe("Still editing");
  expect(errors).toEqual([]);
}, 90_000);

it("keeps replies, messages and submission errors reachable in a short landscape viewport", async () => {
  const { page, drawer, reply, post, create, respond, errors } = await openComments();
  await page.setViewportSize({ width: 844, height: 390 });
  const reachable = (element: Locator) => element.evaluate(node => {
    const { x, y, width, height } = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  });
  const scrollToReply = async () => {
    await drawer.locator(":scope > header").hover();
    await page.mouse.wheel(0, 800);
    await expect.poll(() => reachable(post)).toBe(true);
    expect(await reachable(reply)).toBe(true);
    expect(await reachable(drawer.locator(".comment-message-list article"))).toBe(true);
  };
  await scrollToReply();
  const longReply = "Feedback ".repeat(400).trim();
  await reply.fill(longReply);
  await post.click();
  await respond(undefined, longReply);
  await expect.poll(() => reachable(drawer.getByRole("alert"))).toBe(true);
  expect(await reply.inputValue()).toBe(longReply);

  await drawer.getByRole("button", { name: "Place comment" }).click();
  await page.locator(".placing-comment").waitFor();
  await page.mouse.click(640, 200);
  await create.fill("Another point");
  await scrollToReply();
  await post.click();
  await respond(thread("a", longReply), longReply);
  expect(await create.inputValue()).toBe("Another point");

  await page.setViewportSize({ width: 1440, height: 920 });
  const overflows = (element: Locator) => element.evaluate(node => node.scrollHeight > node.clientHeight);
  expect(await overflows(drawer.locator(".comment-message-list"))).toBe(true);
  expect(await overflows(drawer)).toBe(false);
  expect(errors).toEqual([]);
}, 90_000);

it("retains the pending comment and its anchor until a matching success or an explicit cancel", async () => {
  const { page, drawer, open, create, respond, errors } = await openComments();
  const place = async (x: number) => {
    await drawer.getByRole("button", { name: "Place comment" }).click();
    await page.locator(".placing-comment").waitFor();
    await page.mouse.click(x, 520);
    await create.waitFor();
  };
  const send = drawer.getByRole("button", { name: "Post comment" });
  await place(850);
  const location = drawer.locator(".comment-new-thread header small");
  const anchor = await location.innerText();
  await create.fill("Submitted");
  await send.click();
  await create.fill("New thought");
  await respond(thread("new", "Submitted"), "Submitted");
  expect(await create.isVisible()).toBe(true);
  await open.click();
  await page.locator("body").press("c");
  expect(await create.inputValue()).toBe("New thought");
  expect(await location.innerText()).toBe(anchor);
  await drawer.getByLabel("Cancel new comment").click();
  await place(960);
  expect(await create.inputValue()).toBe("");
  expect(await location.innerText()).not.toBe(anchor);
  await create.fill("Another location");
  await send.click();
  await respond(thread("next", "Another location"), "Another location");
  expect(await create.isVisible()).toBe(false);
  expect(errors).toEqual([]);
}, 90_000);

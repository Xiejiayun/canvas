import assert from "node:assert/strict";
import test from "node:test";
import { chromium, type Page } from "playwright";
import { LocalCanvasStore } from "../src/local/store.js";
import { handleMcpPayload } from "../src/protocol.js";
import { CANVAS_APP_URI, readResource } from "../src/resources.js";
import { callCanvasMcpTool } from "../src/tools.js";

interface Message {
  id?: number;
  method: string;
  params: { name?: string; protocolVersion?: string; mode?: string; contents?: Array<{ resource: { blob: string } }> };
}

async function mount(page: Page, client: LocalCanvasStore, readOnly: boolean) {
  const context = { mode: "local" as const, projectId: "local", client, readOnly };
  const html = (await readResource(CANVAS_APP_URI, context)).contents[0]!.text;
  const initial = await callCanvasMcpTool("open_canvas", {}, context);
  const requests: Message[] = [], errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => { if (/^https?:/u.test(request.url())) errors.push(`Unexpected network access: ${request.url()}`); });
  await page.exposeFunction("serveBridge", async (message: Message) => {
    requests.push(message);
    const { id, method, params } = message;
    if (method === "tools/call") return (await handleMcpPayload(message, context)).body;
    if (method === "ui/notifications/initialized") return [
      { jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: {} } },
      { jsonrpc: "2.0", method: "ui/notifications/tool-result", params: initial },
    ];
    if (id === undefined) return [];
    const result = method === "ui/initialize" ? {
      protocolVersion: "2026-01-26", hostInfo: { name: "test-host", version: "1" },
      hostCapabilities: { serverTools: {}, message: { text: {} }, updateModelContext: { text: {} }, downloadFile: {} },
      hostContext: { theme: "light", availableDisplayModes: ["inline", "fullscreen"], containerDimensions: { height: 650 } },
    } : method === "ui/request-display-mode" ? { mode: params.mode } : {};
    return { jsonrpc: "2.0", id, result };
  });
  await page.setContent('<style>body{margin:0} iframe{width:100%;height:650px;border:0;display:block}</style><iframe sandbox="allow-scripts"></iframe>');
  await page.evaluate(html => {
    const frame = document.querySelector("iframe")!;
    window.addEventListener("message", async event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const bridge = window as unknown as { serveBridge(message: Message): Promise<unknown> };
      const response = await bridge.serveBridge(event.data);
      for (const item of Array.isArray(response) ? response : [response]) frame.contentWindow!.postMessage(item, "*");
    });
    frame.srcdoc = html;
  }, html);
  const view = page.frameLocator("iframe");
  await view.getByText("已连接", { exact: true }).waitFor();
  assert.equal(requests[0]?.method, "ui/initialize");
  assert.equal(requests[0]?.params.protocolVersion, "2026-01-26");
  assert.equal(requests[1]?.method, "ui/notifications/initialized");
  return { view, requests, errors };
}

async function notify(page: Page, message: object) {
  await page.evaluate(data => document.querySelector("iframe")!.contentWindow!.postMessage({ jsonrpc: "2.0", ...data }, "*"), message);
}

async function capture(page: Page, name: string) {
  if (process.env.MCP_TEST_SCREENSHOTS === "1") await page.screenshot({ path: `../../output/mcp-${name}.png` });
}

test("MCP host opens and edits a local App, previews in isolation, downloads, shares and tears down", { timeout: 90_000 }, async testContext => {
  const browser = await chromium.launch();
  const client = new LocalCanvasStore(":memory:");
  testContext.after(async () => { await browser.close(); await client.close(); });
  const page = await browser.newPage({ viewport: { width: 1050, height: 650 } });
  page.setDefaultTimeout(12_000);
  const { view, requests, errors } = await mount(page, client, false);
  const modal = view.getByRole("dialog");
  const action = (name: string) => view.getByRole("button", { name, exact: true });
  const submit = async (name: string) => {
    await modal.getByRole("button", { name, exact: true }).click();
    await view.locator("#workbench:not([inert])").waitFor({ state: "attached" });
    assert.deepEqual(errors, []);
    assert.equal(await view.locator("#notice").isVisible(), false, await view.locator("#notice").textContent() ?? name);
    assert.notEqual(await view.locator("#state").textContent(), "操作未完成", await view.locator("#toast").textContent() ?? name);
  };
  await capture(page, "empty");
  assert.deepEqual(requests.filter(request => request.method === "tools/call").map(request => request.params.name), ["list_resources"]);
  await view.locator("#empty").getByRole("button", { name: "新建画布" }).click();
  await modal.getByLabel("画布名称").fill("演示工作区");
  await submit("创建画布");
  await capture(page, "created");
  assert.equal((await client.listCanvases()).canvases.length, 1, JSON.stringify(requests.map(message => [message.method, message.params?.name])));
  assert.equal(await modal.isVisible(), false, await view.locator("body").innerText());
  await view.locator("#tools").getByRole("button", { name: "新建作品" }).click();
  await modal.getByLabel("名称").fill("离线计数器");
  await submit("下一步");
  await modal.getByLabel("应用源码").fill('<!doctype html><html><head><title>Count</title><link rel="stylesheet" href="app.css"></head><body><button onclick="this.innerText=42">Count</button></body></html>');
  await modal.getByLabel("新文件路径").fill("app.css");
  await submit("添加文件");
  await modal.getByLabel("应用源码").fill("button { color: rgb(10, 20, 30); }");
  await submit("创建应用");
  await action("预览").waitFor();
  assert.equal(requests.some(request => request.params?.name === "render_artifact"), false);
  await action("生成缩略图").click();
  await view.locator("#world img").waitFor({ timeout: 30_000 });
  await capture(page, "board");
  await action("隐藏缩略图").click();
  await view.locator("#world img").waitFor({ state: "detached" });
  await action("预览").click();
  const frame = modal.locator("iframe");
  assert.equal(await frame.getAttribute("sandbox"), "allow-scripts");
  const counter = frame.contentFrame().frameLocator("iframe").getByRole("button");
  await counter.click();
  assert.equal(await counter.innerText(), "42");
  assert.equal(await counter.evaluate(node => getComputedStyle(node).color), "rgb(10, 20, 30)");
  await frame.contentFrame().locator("body").evaluate(() => {
    parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-cancelled", params: { reason: "nested" } }, "*");
  });
  await submit("关闭");
  assert.equal(await view.getByText("nested").count(), 0);
  await action("编辑").click();
  await modal.getByLabel("名称", { exact: true }).fill("新版计数器");
  await submit("保存新版本");
  await view.locator("#inspector").getByText("新版计数器", { exact: true }).waitFor();
  await action("版本").click();
  await modal.getByText(/v2 · 当前放置/u).waitFor();
  await submit("关闭");
  await action("导出").click();
  await submit("ZIP");
  await submit("关闭");
  const blob = requests.find(request => request.method === "ui/download-file")?.params.contents?.[0]?.resource.blob;
  assert.ok(blob && Buffer.from(blob, "base64").subarray(0, 2).toString() === "PK");
  await action("交给 Agent").click();
  await submit("附加为上下文");
  const shared = requests.find(request => request.method === "ui/update-model-context");
  assert.match(JSON.stringify(shared), /elementRevision/u);
  assert.doesNotMatch(JSON.stringify(shared), /app\.css|onclick/u);
  await action("撤销").click();
  await action("重做").click();
  await action("创建画框").click();
  await submit("创建画框");
  await action("解散画框").waitFor();
  await notify(page, { method: "ui/notifications/host-context-changed", params: { theme: "dark" } });
  await view.locator('html[data-theme="dark"]').waitFor();
  await page.setViewportSize({ width: 380, height: 650 });
  await action("侧栏").waitFor();
  await capture(page, "mobile");
  assert.equal(await view.locator("body").evaluate(node => node.scrollWidth <= node.clientWidth), true);
  const frameBox = await view.locator("#world .frame").boundingBox();
  const inspector = await view.locator("#inspector").boundingBox();
  assert.ok(frameBox && inspector && frameBox.y + frameBox.height < inspector.y);
  await action("侧栏").click();
  await action("历史").click();
  await view.locator("#panel .record").first().waitFor();
  await page.setViewportSize({ width: 1050, height: 650 });
  await view.locator("#tools").getByRole("button", { name: "新建作品" }).click();
  await modal.getByLabel("名称").fill("本地海报");
  await modal.getByLabel("类型").selectOption("poster");
  await submit("下一步");
  await submit("创建文档");
  await action("预览").click();
  await modal.getByRole("img", { name: "本地海报" }).waitFor({ timeout: 30_000 });
  await submit("导出");
  await submit("PNG");
  const png = requests.filter(request => request.method === "ui/download-file")[1]?.params.contents?.[0]?.resource.blob;
  assert.ok(png && Buffer.from(png, "base64").subarray(1, 4).toString() === "PNG");
  await submit("关闭");
  await notify(page, { id: 900, method: "ui/resource-teardown", params: {} });
  await view.locator("#workbench").waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
});

test("read-only App keeps browsing available without exposing writes", { timeout: 60_000 }, async testContext => {
  const browser = await chromium.launch();
  const client = new LocalCanvasStore(":memory:");
  testContext.after(async () => { await browser.close(); await client.close(); });
  await client.createCanvas("local", { canvasId: "board", title: "Read only", intent: "" });
  const page = await browser.newPage();
  page.setDefaultTimeout(12_000);
  const { view, errors } = await mount(page, client, true);
  assert.equal(await view.getByRole("button", { name: /新建|删除|撤销|重做/u }).count(), 0);
  await view.getByRole("button", { name: "工具箱" }).click();
  assert.doesNotMatch(await view.getByLabel("选择工具").textContent() ?? "", /mutate_artifact|create_canvas|create_app/u);
  assert.deepEqual(errors, []);
});

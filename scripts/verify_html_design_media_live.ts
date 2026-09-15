/** Real Copilot media generation + narrow edit acceptance. --preflight and --verify-existing make no model calls. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
import { CopilotClient } from "../packages/product-runtime/node_modules/@github/copilot-sdk/dist/index.js";
import type { Browser, Frame, Page } from "../apps/browser-runner/node_modules/playwright/index.js";
import { CopilotPrototypeGenerationProvider } from "../packages/product-runtime/src/copilot-prototype-generation-provider.js";
import { nativeToolName } from "../packages/product-runtime/src/copilot-tool-policy.js";
import { HttpHtmlAppInspector, type HtmlAppInspection, type HtmlAppInspectionProbe } from "../packages/product-runtime/src/html-app-inspector.js";
import { HTML_DESIGN_MEDIA_ASSETS, HTML_DESIGN_MEDIA_LICENSES } from "../packages/product-runtime/src/html-design-media-data.js";
import { HTML_DESIGN_MEDIA_CATALOG, HTML_DESIGN_MEDIA_GUIDANCE } from "../packages/product-runtime/src/html-design-media.js";
import { buildUiDeliverable } from "../packages/product-runtime/src/ui-deliverable.js";
import { renderHtmlPrototypeHtml, validatePrototypeArtifactDocument, type HtmlPrototypeDocument } from "../packages/prototype-artifacts/src/index.js";
import { createCopilotLiveRenderer } from "./copilot-live-workspace.js";
import { resolveChromium } from "./a24-acceptance/cdp.js";

const root = resolve(process.cwd());
const outputRoot = resolve(root, "output/commercial-design-assets/live");
const output = resolve(root, process.env.CANVAS_MEDIA_TEST_OUTPUT ?? outputRoot);
assert.ok(output === outputRoot || output.startsWith(outputRoot + sep), "Evidence must remain inside output/commercial-design-assets/live");
const preflight = process.argv.includes("--preflight"), verifyExisting = process.argv.includes("--verify-existing");
assert.ok(!(preflight && verifyExisting), "Choose only one non-inference mode");
const model = process.env.CANVAS_HTML_TEST_MODEL ?? "gpt-5.6-sol";
const timeoutMs = 600_000;
const initialTitle = "让好想法，在这里相遇。", editedTitle = "和有趣的人，把想法做出来。";
const members = ["林夏", "陈默", "苏禾", "周予", "许言", "宋宁"];
const intent = `设计并实现一个中文创作者社区单页 App，名叫“一起造物”。为想结识合作伙伴的设计师、开发者和独立创作者提供清晰、有温度的成员发现体验。使用成熟的编辑式排版、明确层级、充足留白和克制的品牌配色，不套用数据后台模板。主标题 #welcome-title 的完整文字是“${initialTitle}”。介绍中清楚说明这是本地示例成员，收藏只保留在本次页面会话，没有真实邀请、关注或消息发送。
展示恰好六位成员：${members.join("、")}，每人提供具体专业、所在城市、一句可信的合作方向。每人的最外层容器有 data-member-card 属性。请读取实际素材目录，为六人选择同一 DiceBear 风格的六个不同头像 specimen，用真实 canvas-assets/avatars/ 完整路径，给每张成员头像 img 添加 data-member-avatar。保持同一人的头像一致；无需生成新图片或把 SVG 内容写进响应。为欢迎区有意选择一张原版 Open Peeps 插画，使用真实 canvas-assets/illustrations/open-peeps/ 路径，放在 img#welcome-illustration，保留人物比例且在桌面和手机都展示。
实现一条完整、可逆的本地收藏流程：林夏的收藏按钮 id=favorite-member，初始 aria-pressed=false，点击变 true，文字或形状同时表达已收藏，再点可取消。#saved-count 内仅有收藏总数整数，初始0。按钮 #saved-only 切换“只看收藏”，用 aria-pressed 表达状态，初始 false；过滤后 #visible-count 内仅有实际可见成员数量，初始6。没有收藏且开启筛选时，隐藏全部成员卡，显示 #members-empty 的有用空状态；退出筛选恢复完整列表。成员容器使用 hidden 或 display:none 隐藏，以便真实浏览器验证。其他呈现为操作的控件也必须有意义地工作，避免额外页面和不必要功能。
只使用一个 HTML 入口、原生 HTML/CSS/JavaScript 和所提供的本地素材。无需 React、npm 构建、CDN、外部图片、网络字体、数据库或业务 API。许可由 Canvas 随素材打包，许可与检查标记不属于产品界面。适配1280px桌面与390px手机，无横向溢出、文字遮挡或空白图片。提供清晰焦点、按钮名称和合适图片替代文字。先记录设计方案，再真实渲染并检查这两个宽度和收藏流程，最后提交完整原生 HTML App，不提问。`;
const editIntent = `只做一处文案修改：将 #welcome-title 中的“${initialTitle}”改为“${editedTitle}”。保持 App 身份、创建时间、布局、其他文字、成员、收藏与筛选行为不变。保留全部既有 canvas-assets/ SVG 和许可文件逐字节不变，不重画、不重新生成也不返回它们的大段内容。实际检查桌面、手机和收藏流程后提交。`;
const probes: HtmlAppInspectionProbe[] = [
  { type: "click", selector: "#favorite-member" }, { type: "click", selector: "#saved-only" },
  { type: "click", selector: "#favorite-member" }, { type: "click", selector: "#saved-only" },
];
const hash = (value: string | Buffer) => `sha256:${createHash("sha256").update(value).digest("hex")}`;
const json = (path: string, value: unknown) => writeFile(path, JSON.stringify(value, null, 2));
let credential = "";
function safeText(value: unknown) {
  let text = value instanceof Error ? value.message : String(value);
  if (credential) text = text.replaceAll(credential, "[redacted]");
  return text.replace(/(?:gh[pousr]_[a-zA-Z0-9_]+|github_pat_[a-zA-Z0-9_]+)/gu, "[redacted]").replace(/Bearer\s+\S+/giu, "Bearer [redacted]").slice(0, 2000);
}
function mediaReferences(value: string) {
  return [...new Set([...value.matchAll(/canvas-assets\/(?:avatars\/[a-z0-9-]+|illustrations\/open-peeps\/[a-z0-9-]+)\.svg/gu)].map(match => match[0]))].sort();
}
async function saveInspection(directory: string, prefix: string, inspection: HtmlAppInspection) {
  await json(join(directory, `${prefix}.json`), { ...inspection, screenshots: inspection.screenshots.map(({ base64, ...image }) => { void base64; return image; }) });
  for (const image of inspection.screenshots) await writeFile(join(directory, `${prefix}-${image.label}.png`), Buffer.from(image.base64, "base64"));
}

function verifyMedia(document: HtmlPrototypeDocument) {
  validatePrototypeArtifactDocument(document);
  const catalog: Record<string, { svg: string; sha256: string; family: "dicebear" | "open-peeps" }> = HTML_DESIGN_MEDIA_ASSETS;
  const references = mediaReferences(document.files.filter(file => !file.path.startsWith("canvas-assets/")).map(file => file.content).join("\n"));
  const avatars = references.filter(path => path.startsWith("canvas-assets/avatars/"));
  assert.equal(avatars.length, 6, "The provider must choose six distinct actual catalog avatars");
  assert.equal(new Set(avatars.map(path => path.replace(/-\d+\.svg$/u, ""))).size, 1, "Use one consistent avatar style");
  assert.ok(references.some(path => path.startsWith("canvas-assets/illustrations/open-peeps/")), "An intentional original illustration must be referenced");
  const assets = references.map(path => {
    const original = catalog[path], file = document.files.find(file => file.path === path);
    assert.ok(original, `Unknown generated media path: ${path}`); assert.ok(file, `Host did not materialize ${path}`);
    assert.equal(file.content, original.svg, `SVG differs from the supplied catalog: ${path}`);
    assert.equal(hash(file.content).replace(/^sha256:/u, ""), original.sha256.replace(/^sha256:/u, ""));
    return { path, family: original.family, sha256: hash(file.content), bytes: Buffer.byteLength(file.content) };
  });
  const allMediaFiles = document.files.filter(file => /^canvas-assets\/(?:avatars|illustrations)\//u.test(file.path));
  assert.deepEqual(allMediaFiles.map(file => file.path).sort(), references, "Unused catalog media should not be bundled");
  const licenses = Object.values(HTML_DESIGN_MEDIA_LICENSES).map(notice => {
    const file = document.files.find(file => file.path === notice.path);
    assert.ok(file, `Missing family notice ${notice.path}`); assert.equal(file.content, notice.content, `Incorrect family notice ${notice.path}`);
    return { path: file.path, sha256: hash(file.content), bytes: Buffer.byteLength(file.content) };
  });
  assert.equal(document.files.filter(file => /\.html$/iu.test(file.path)).length, 1, "Use one native HTML page");
  return { assets, licenses, sourceFiles: document.files.length, sourceBytes: document.files.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0) };
}

async function saveExports(document: HtmlPrototypeDocument, directory: string, revisionNumber: number) {
  await json(join(directory, "document.json"), document);
  const deliverable = buildUiDeliverable({ artifactId: document.prototypeId, projectId: "commercial-media-acceptance", revisionId: `media-revision-${revisionNumber}`, revisionNumber, status: "draft", createdAt: document.updatedAt, createdBy: "real-copilot-acceptance", contentHash: hash(JSON.stringify(document)), document });
  const zip = deliverable.zip.bytes, entries = new Map<string, string>();
  let offset = 0;
  while (offset + 30 <= zip.length && zip.readUInt32LE(offset) === 0x04034b50) {
    assert.equal(zip.readUInt16LE(offset + 8), 0, "The production source ZIP uses stored entries");
    const size = zip.readUInt32LE(offset + 18), nameLength = zip.readUInt16LE(offset + 26), extraLength = zip.readUInt16LE(offset + 28);
    const name = zip.subarray(offset + 30, offset + 30 + nameLength).toString("utf8"), start = offset + 30 + nameLength + extraLength;
    assert.ok(start + size <= zip.length); assert.ok(!entries.has(name), "ZIP entries must be unique");
    entries.set(name, zip.subarray(start, start + size).toString("utf8")); offset = start + size;
  }
  assert.equal(entries.size, document.files.length);
  const fileHashes = [];
  for (const file of document.files) {
    assert.equal(entries.get(file.path), file.content, `Exported ZIP changed ${file.path}`);
    const target = resolve(directory, "source", file.path); assert.ok(target.startsWith(resolve(directory, "source") + sep));
    await mkdir(dirname(target), { recursive: true }); await writeFile(target, file.content);
    fileHashes.push({ path: file.path, sha256: hash(file.content), bytes: Buffer.byteLength(file.content) });
  }
  const html = renderHtmlPrototypeHtml(document);
  assert.equal(deliverable.html.bytes.toString("utf8"), html, "Production standalone export must use canonical source");
  await writeFile(join(directory, "app.html"), deliverable.html.bytes); await writeFile(join(directory, "source.zip"), zip);
  await json(join(directory, "source-files.json"), fileHashes);
  await json(join(directory, "exports.json"), { htmlSha256: hash(deliverable.html.bytes), zipSha256: hash(zip), zipEntries: [...entries.keys()], exactSourceBytes: true });
  return { html, entries };
}

async function verifyFlow(frame: Frame) {
  const rows = () => frame.locator("[data-member-card]:visible").count();
  const counter = async (id: string) => Number((await frame.locator(id).innerText()).trim());
  assert.equal(await rows(), 6); assert.equal(await counter("#visible-count"), 6); assert.equal(await counter("#saved-count"), 0);
  assert.equal(await frame.locator("#favorite-member").getAttribute("aria-pressed"), "false");
  await frame.locator("#saved-only").click(); assert.equal(await frame.locator("#saved-only").getAttribute("aria-pressed"), "true");
  assert.equal(await rows(), 0); assert.equal(await counter("#visible-count"), 0); await frame.locator("#members-empty").filter({ hasText: /\S/u }).waitFor();
  await frame.locator("#saved-only").click(); assert.equal(await rows(), 6);
  await frame.locator("#favorite-member").click(); assert.equal(await counter("#saved-count"), 1);
  assert.equal(await frame.locator("#favorite-member").getAttribute("aria-pressed"), "true");
  await frame.locator("#saved-only").click(); assert.equal(await rows(), 1); assert.equal(await counter("#visible-count"), 1);
  assert.match(await frame.locator("[data-member-card]:visible").innerText(), /林夏/u);
  await frame.locator("#favorite-member").click(); assert.equal(await rows(), 0); assert.equal(await counter("#saved-count"), 0);
  assert.equal(await counter("#visible-count"), 0); await frame.locator("#members-empty").waitFor();
  await frame.locator("#saved-only").click(); assert.equal(await rows(), 6); assert.equal(await counter("#visible-count"), 6);
  assert.equal(await frame.locator("#saved-only").getAttribute("aria-pressed"), "false");
  return ["empty favorites has useful feedback", "favorite and count update together", "saved-only filter contains the chosen member", "removal updates the active filter", "leaving the filter restores all six members"];
}

async function verifyImagePixels(page: Page, frame: Frame, directory: string, prefix: string) {
  const images = [{ selector: "img[data-member-avatar]", name: "avatar" }, { selector: "img#welcome-illustration", name: "illustration" }];
  const results = [];
  for (const { selector, name } of images) {
    const image = frame.locator(selector).first(); await image.scrollIntoViewIfNeeded();
    const png = await image.screenshot({ path: join(directory, `${prefix}-${name}.png`), animations: "disabled" });
    const pixels = await page.evaluate(async encoded => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(encoded), value => value.charCodeAt(0))], { type: "image/png" }));
      const canvas = globalThis.document.createElement("canvas"); canvas.width = bitmap.width; canvas.height = bitmap.height;
      const context = canvas.getContext("2d")!; context.drawImage(bitmap, 0, 0); bitmap.close();
      const colors = new Set<number>(), data = context.getImageData(0, 0, canvas.width, canvas.height).data;
      for (let index = 0; index < data.length; index += 4) colors.add((data[index]! << 16) | (data[index + 1]! << 8) | data[index + 2]!);
      return { width: canvas.width, height: canvas.height, uniqueColors: colors.size };
    }, png.toString("base64"));
    assert.ok(pixels.width >= 24 && pixels.height >= 24 && pixels.uniqueColors > 8, `${name} must render nonblank pixels`);
    results.push({ name, ...pixels, screenshotSha256: hash(png) });
  }
  return results;
}

async function verifyViewport(document: HtmlPrototypeDocument, phase: string, directory: string, width: number, browser: Browser, inspector: HttpHtmlAppInspector, exported: Awaited<ReturnType<typeof saveExports>>, mode: "standalone" | "source-zip") {
  const viewport = { width, height: width === 390 ? 844 : 850 }, prefix = `${mode}-${width}`;
  const page = await browser.newPage({ viewport, reducedMotion: "reduce" }); page.setDefaultTimeout(15_000);
  const runtimeErrors: string[] = [], failedResources: string[] = [], remoteRequests: string[] = [];
  const origin = "http://canvas-zip-acceptance.invalid";
  page.on("pageerror", error => runtimeErrors.push(safeText(error)));
  page.on("requestfailed", request => failedResources.push(safeText(`${request.resourceType()}: ${request.failure()?.errorText ?? "failed"}`)));
  await page.route(/^https?:/u, async route => {
    const url = new URL(route.request().url());
    if (mode === "source-zip" && url.origin === origin) {
      const path = decodeURIComponent(url.pathname.slice(1)), content = exported.entries.get(path);
      const type = /\.svg$/iu.test(path) ? "image/svg+xml" : /\.css$/iu.test(path) ? "text/css" : /\.m?js$/iu.test(path) ? "text/javascript" : /\.json$/iu.test(path) ? "application/json" : /\.html$/iu.test(path) ? "text/html" : "text/plain";
      if (content !== undefined) { await route.fulfill({ status: 200, contentType: `${type}; charset=utf-8`, body: content }); return; }
      if (path === "favicon.ico") { await route.fulfill({ status: 204, body: "" }); return; }
      failedResources.push(`ZIP resource missing: ${path}`);
    } else remoteRequests.push(`${url.origin}${url.pathname}`);
    await route.abort("blockedbyclient");
  });
  try {
    let findings: HtmlAppInspection["findings"] = [];
    if (mode === "standalone") {
      const inspection = await inspector.inspect({ inspectionId: `media-${phase}-${width}`, html: exported.html, htmlContentHash: hash(exported.html), viewport, probes });
      await saveInspection(directory, `final-inspection-${width}`, inspection); findings = inspection.findings;
      assert.ok(inspection.probes.every(probe => probe.status === "passed")); assert.equal(findings.filter(finding => finding.severity === "error").length, 0);
      await page.setContent(exported.html); await page.locator('#canvas-html-app[data-canvas-html-ready="true"]').waitFor();
    } else await page.goto(`${origin}/${document.entrypoint}`);
    const frame = mode === "standalone" ? await (await page.locator("#canvas-html-app").elementHandle())!.contentFrame() : page.mainFrame(); assert.ok(frame);
    await frame.evaluate(async () => { await globalThis.document.fonts.ready; await Promise.allSettled([...globalThis.document.images].map(image => image.decode())); });
    const expectedTitle = phase === "edited" ? editedTitle : initialTitle;
    assert.equal((await frame.locator("#welcome-title").innerText()).replace(/\s+/gu, ""), expectedTitle);
    const memberText = await frame.locator("[data-member-card]").allInnerTexts();
    for (const member of members) assert.ok(memberText.some(text => text.includes(member)), `Missing member ${member}`);
    const metrics = await frame.evaluate<{ media: Array<{ role: string; visible: boolean; alt: string | null; width: number; height: number; naturalWidth: number; naturalHeight: number; complete: boolean }>; overflow: number; brokenImages: unknown[]; unnamedControls: string[]; failedFonts: string[] }>(`(() => {
      const visible = element => { const rect = element.getBoundingClientRect(), style = getComputedStyle(element); return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden"; };
      const media = [...globalThis.document.querySelectorAll("img[data-member-avatar],img#welcome-illustration")].map(image => { const rect = image.getBoundingClientRect(); return { role: image.id === "welcome-illustration" ? "illustration" : "avatar", visible: visible(image), alt: image.getAttribute("alt"), width: rect.width, height: rect.height, naturalWidth: image.naturalWidth, naturalHeight: image.naturalHeight, complete: image.complete }; });
      return { media, overflow: globalThis.document.documentElement.scrollWidth - globalThis.document.documentElement.clientWidth,
        brokenImages: [...globalThis.document.images].filter(image => visible(image) && (!image.complete || image.naturalWidth === 0)).map(image => ({ alt: image.alt })),
        unnamedControls: [...globalThis.document.querySelectorAll("button,a,[role=button]")].filter(visible).filter(element => !(element.getAttribute("aria-label") || element.getAttribute("title") || element.textContent || "").trim() && ![...element.querySelectorAll("img")].some(image => Boolean(image.alt.trim()))).map(element => element.tagName),
        failedFonts: [...globalThis.document.fonts].filter(font => font.status === "error").map(font => font.family) };
    })()`);
    await page.screenshot({ path: join(directory, `${prefix}.png`), animations: "disabled" });
    const maximumScroll = await frame.evaluate(() => Math.max(0, globalThis.document.documentElement.scrollHeight - innerHeight));
    assert.ok(maximumScroll <= 12_000, "The six-member page must have a bounded useful length");
    for (let offset = viewport.height - 96, part = 1; maximumScroll > 0; offset += viewport.height - 96, part++) {
      const top = Math.min(offset, maximumScroll); await frame.evaluate(async top => { scrollTo({ top, behavior: "instant" }); await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); }, top);
      await page.screenshot({ path: join(directory, `${prefix}-scroll-${part}.png`), animations: "disabled" }); if (top === maximumScroll) break;
    }
    assert.equal(metrics.media.filter(image => image.role === "avatar").length, 6); assert.equal(metrics.media.filter(image => image.role === "illustration").length, 1);
    assert.ok(metrics.media.every(image => image.visible && image.complete && image.naturalWidth > 0 && image.alt !== null));
    assert.ok(metrics.overflow <= 2, `Horizontal overflow: ${metrics.overflow}px`); assert.deepEqual(metrics.brokenImages, []); assert.deepEqual(metrics.unnamedControls, []); assert.deepEqual(metrics.failedFonts, []);
    const pixelEvidence = await verifyImagePixels(page, frame, directory, prefix);
    await frame.evaluate(() => scrollTo(0, 0)); const flow = await verifyFlow(frame);
    await page.screenshot({ path: join(directory, `${prefix}-after-flow.png`), animations: "disabled" });
    assert.deepEqual(runtimeErrors, []); assert.deepEqual(failedResources, []); assert.deepEqual(remoteRequests, []);
    if (mode === "standalone") assert.equal(await page.locator("#canvas-html-app").getAttribute("data-canvas-html-error"), null);
    const result = { status: "passed", mode, width, flow, metrics, pixelEvidence, findings, runtimeErrors, failedResources, remoteRequests };
    await json(join(directory, `${prefix}.json`), result); return result;
  } catch (error) {
    await page.screenshot({ path: join(directory, `${prefix}-failure.png`), animations: "disabled" }).catch(() => undefined);
    const result = { status: "failed", mode, width, error: safeText(error), runtimeErrors, failedResources, remoteRequests };
    await json(join(directory, `${prefix}.json`), result); return result;
  } finally { await page.close(); }
}

async function runPhase(phase: "generated" | "edited", token: string, browser: Browser, inspector: HttpHtmlAppInspector, original?: HtmlPrototypeDocument) {
  const directory = join(output, phase); await mkdir(directory, { recursive: true });
  const report: Record<string, unknown> = { phase, status: "running", startedAt: new Date().toISOString(), model, inference: verifyExisting ? "saved real Copilot source; no new model calls" : "real GitHub Copilot", visualReview: "pending human review of captured renderings" };
  const toolEvents: unknown[] = [], progressEvents: unknown[] = [];
  let inspectionCount = 0, evidence = Promise.resolve();
  const save = () => json(join(directory, verifyExisting ? "reverification.json" : "result.json"), report);
  const request = phase === "generated" ? intent : editIntent;
  if (!verifyExisting) await json(join(directory, "request.json"), { intent: request, model, artifactEdit: original === undefined ? undefined : { sourceSha256: hash(JSON.stringify(original)), scope: "prototype" } });
  await save();
  try {
    let document: HtmlPrototypeDocument;
    if (verifyExisting) {
      document = JSON.parse(await readFile(join(directory, "document.json"), "utf8")) as HtmlPrototypeDocument;
      const previous = JSON.parse(await readFile(join(directory, "result.json"), "utf8")) as { sourceSha256?: string };
      assert.equal(hash(JSON.stringify(document)), previous.sourceSha256, "Reverification cannot replace the saved real generation");
    } else {
      const provider = new CopilotPrototypeGenerationProvider({ model, tokenProvider: async () => token, timeoutMs,
        createClient(configuration) {
          const client = new CopilotClient(configuration), create = client.createSession.bind(client);
          client.createSession = sessionConfig => create({ ...sessionConfig,
            ...(sessionConfig.tools === undefined ? {} : { tools: sessionConfig.tools.map(tool => {
              const handler = tool.handler;
              if (handler === undefined) return tool;
              return { ...tool, handler: async (...invocation: Parameters<typeof handler>) => {
                const result = await handler(...invocation);
                const serialized = JSON.stringify(invocation[0]) ?? "";
                toolEvents.push({ at: new Date().toISOString(), stage: "complete", name: tool.name, references: mediaReferences(serialized), readsAssetCatalog: serialized.includes("asset-catalog.txt"), resultType: typeof result === "object" && result !== null && "resultType" in result ? result.resultType : typeof result });
                await json(join(directory, "tool-events.json"), toolEvents); return result;
              } };
            }) }),
            onEvent(event) { sessionConfig.onEvent?.(event); if (event.type === "tool.execution_start") { const name = nativeToolName(event.data.mcpToolName ?? event.data.toolName); toolEvents.push({ at: new Date().toISOString(), stage: "start", name }); console.log(`TOOL ${phase} ${name}`); } },
          }); return client;
        },
        htmlAppInspector: { async inspect(input) {
          const prefix = `provider-inspection-${String(++inspectionCount).padStart(3, "0")}-${input.viewport.width}`;
          await writeFile(join(directory, `${prefix}-input.html`), input.html);
          await json(join(directory, `${prefix}-request.json`), { inspectionId: input.inspectionId, htmlContentHash: input.htmlContentHash, viewport: input.viewport, probes: input.probes ?? [] });
          try { const result = await inspector.inspect(input); await saveInspection(directory, prefix, result); console.log(`INSPECT ${phase} ${input.viewport.width}px errors=${result.findings.filter(finding => finding.severity === "error").length}`); return result; }
          catch (error) { await json(join(directory, `${prefix}-failure.json`), { error: safeText(error) }); throw error; }
        } },
      });
      console.log(`${phase === "generated" ? "GENERATE" : "EDIT"} commercial media`);
      const result = await provider.generate({ kind: "web", purpose: "prototype", prototypeId: original?.prototypeId ?? "commercial-media-community", intent: request, now: new Date().toISOString(), signal: AbortSignal.timeout(timeoutMs),
        ...(original === undefined ? {} : { artifactEdit: { document: original, scope: "prototype" as const, semanticObjectIds: [] } }),
        onProgress(progress) {
          const snapshot = structuredClone(progress);
          evidence = evidence.then(async () => {
            progressEvents.push({ at: new Date().toISOString(), steps: snapshot.steps.map(step => ({ ...step, label: safeText(step.label) })), tools: snapshot.tools?.map(tool => ({ ...tool, label: safeText(tool.label) })), pages: snapshot.pages });
            await json(join(directory, "progress.json"), progressEvents);
            if (snapshot.pagePreview) await json(join(directory, "published-candidate.json"), snapshot.pagePreview.document);
          }); void evidence.catch(() => undefined);
        },
        onInteraction: async interaction => { if (interaction.kind === "permission") return { kind: "permission", approved: true }; throw new Error("The bounded acceptance unexpectedly requested clarification"); },
      });
      await evidence; assert.equal(result.document.kind, "html"); document = result.document as HtmlPrototypeDocument;
      await json(join(directory, "document.json"), document);
      if (result.designBrief) await json(join(directory, "design-brief.json"), result.designBrief);
      report.providerId = result.providerId; report.providerInspections = inspectionCount;
    }
    report.sourceSha256 = hash(JSON.stringify(document)); await save();
    const inventory = verifyMedia(document); await json(join(directory, "media-inventory.json"), inventory); report.media = inventory;
    if (original) {
      assert.equal(document.prototypeId, original.prototypeId); assert.equal(document.createdAt, original.createdAt); assert.equal(document.entrypoint, original.entrypoint);
      const preserved = original.files.filter(file => file.path.startsWith("canvas-assets/")).map(file => {
        assert.equal(document.files.find(candidate => candidate.path === file.path)?.content, file.content, `Narrow edit changed existing asset/license ${file.path}`);
        return { path: file.path, sha256: hash(file.content), byteIdentical: true };
      });
      assert.ok(preserved.length >= 9); await json(join(directory, "preserved-assets.json"), preserved); report.preservedAssets = preserved;
      report.changedSourceFiles = document.files.filter(file => original.files.find(previous => previous.path === file.path)?.content !== file.content).map(file => file.path);
    }
    const exported = await saveExports(document, directory, original ? 2 : 1), checks = [];
    for (const width of [1280, 390]) for (const mode of ["standalone", "source-zip"] as const) {
      const check = await verifyViewport(document, phase, directory, width, browser, inspector, exported, mode); checks.push(check); report.checks = checks; await save();
      console.log(`VERIFY ${phase} ${mode} ${width}px ${check.status}${"error" in check ? `: ${check.error}` : ""}`);
    }
    report.status = checks.every(check => check.status === "passed") ? "functional-and-media-pass" : "failed";
    return { document, report };
  } catch (error) { report.status = "failed"; report.error = safeText(error); console.log(`FAIL ${phase}: ${safeText(error)}`); return { document: undefined, report }; }
  finally { await evidence.catch(() => undefined); report.finishedAt = new Date().toISOString(); if (!verifyExisting) await json(join(directory, "tool-events.json"), toolEvents); await save(); }
}

async function main() {
  await mkdir(output, { recursive: true });
  credential = verifyExisting ? "" : process.env.CANVAS_COPILOT_TEST_TOKEN?.trim() || execFileSync("gh", ["auth", "token", "--hostname", "github.com"], { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }).trim();
  const account = verifyExisting ? undefined : execFileSync("gh", ["api", "user", "--jq", ".login"], { encoding: "utf8", windowsHide: true, env: { ...process.env, GH_TOKEN: credential }, stdio: ["ignore", "pipe", "ignore"] }).trim();
  const local = await createCopilotLiveRenderer();
  try {
    const inspector = new HttpHtmlAppInspector({ baseUrl: local.configuration.baseUrl, tokenFile: "acceptance-memory-token", readToken: async () => local.configuration.token, timeoutMs: 90_000 });
    if (preflight) {
      const document: HtmlPrototypeDocument = { schemaVersion: 1, kind: "html", prototypeId: "media-preflight", name: "Media renderer preflight", preset: "web", defaultViewport: { width: 390, height: 844 }, entrypoint: "index.html", createdAt: "2026-09-15", updatedAt: "2026-09-15", files: [{ path: "index.html", content: '<!doctype html><html lang="zh-CN"><head><title>环境预检</title></head><body><h1>真实渲染环境可用</h1></body></html>' }] };
      const html = renderHtmlPrototypeHtml(document), inspection = await inspector.inspect({ inspectionId: "media-preflight", html, htmlContentHash: hash(html), viewport: { width: 390, height: 844 }, probes: [] });
      assert.equal(inspection.findings.filter(finding => finding.severity === "error").length, 0); assert.ok(inspection.screenshots.length);
      await saveInspection(output, "preflight-inspection", inspection);
      await json(join(output, "preflight.json"), { at: new Date().toISOString(), account, renderer: inspection.rendererVersion, catalogAssets: Object.keys(HTML_DESIGN_MEDIA_ASSETS).length, catalogSha256: hash(HTML_DESIGN_MEDIA_CATALOG), realModelCalls: 0, productionChanged: false });
      console.log("PREFLIGHT PASS: authenticated account and real Chromium inspection; no model call"); return;
    }
    const { chromium } = createRequire(join(root, "apps/browser-runner/package.json"))("playwright") as typeof import("../apps/browser-runner/node_modules/playwright/index.js");
    const browser = await chromium.launch({ headless: true, executablePath: resolveChromium() });
    try {
      if (!verifyExisting) { await writeFile(join(output, "asset-catalog.txt"), HTML_DESIGN_MEDIA_CATALOG); await writeFile(join(output, "asset-guidance.txt"), HTML_DESIGN_MEDIA_GUIDANCE); }
      const generated = await runPhase("generated", credential, browser, inspector), reports = [generated.report];
      if (generated.document && generated.report.status === "functional-and-media-pass") reports.push((await runPhase("edited", credential, browser, inspector, generated.document)).report);
      const passed = reports.length === 2 && reports.every(report => report.status === "functional-and-media-pass");
      await json(join(output, verifyExisting ? "reverification-summary.json" : "summary.json"), { at: new Date().toISOString(), account, model, status: passed ? "functional-and-media-pass" : "failed", inference: verifyExisting ? "unchanged saved real Copilot source" : "real GitHub Copilot generation and edit", productionChanged: false, catalogSha256: hash(HTML_DESIGN_MEDIA_CATALOG), reports,
        boundaries: ["Provider generation and edit use authenticated GitHub Copilot; no mock provider", "Standalone exports render in the real opaque Canvas iframe", "ZIP source entries are served byte-for-byte by Playwright routing without external network", "Local favorite/filter actions do not send real business requests", "This harness does not test production deployment, OAuth login flow, durable workspace persistence or human visual approval"],
        visualReview: "pending human review of saved desktop/mobile screenshots; functional pass is not visual approval" });
      if (!passed) process.exitCode = 1;
    } finally { await browser.close(); }
  } finally { await local.close(); }
}
main().catch(error => { console.error(safeText(error)); process.exitCode = 1; });

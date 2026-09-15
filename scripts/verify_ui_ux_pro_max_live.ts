/** Real Copilot style-library acceptance; --preflight checks auth/rendering without a model call. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
import { CopilotClient } from "@github/copilot-sdk";
import type { Browser } from "../apps/browser-runner/node_modules/playwright/index.js";
import { CopilotPrototypeGenerationProvider } from "../packages/product-runtime/src/copilot-prototype-generation-provider.js";
import { nativeToolName } from "../packages/product-runtime/src/copilot-tool-policy.js";
import { HttpHtmlAppInspector, type HtmlAppInspection } from "../packages/product-runtime/src/html-app-inspector.js";
import { UI_UX_PRO_MAX_LICENSE, UI_UX_PRO_MAX_SOURCE } from "../packages/product-runtime/src/ui-ux-pro-max-data.js";
import { renderHtmlPrototypeHtml, type HtmlPrototypeDocument } from "../packages/prototype-artifacts/src/index.js";
import { createCopilotLiveRenderer } from "./copilot-live-workspace.js";
import { resolveChromium } from "./a24-acceptance/cdp.js";

const root = resolve(process.cwd());
const outputRoot = resolve(root, "output/ui-ux-pro-max");
const output = resolve(root, process.env.CANVAS_UI_UX_PRO_MAX_OUTPUT ?? "output/ui-ux-pro-max/live");
assert.ok(output === outputRoot || output.startsWith(outputRoot + sep), "Evidence must stay inside output/ui-ux-pro-max");
const model = process.env.CANVAS_HTML_TEST_MODEL ?? "gpt-5.6-sol";
const preflight = process.argv.includes("--preflight"), verifyExisting = process.argv.includes("--verify-existing");
const events = [
  { name: "字体与城市工作坊", tag: "排版", date: "2026-09-20", place: "上海·愚园路工作室" },
  { name: "独立出版交流夜", tag: "出版", date: "2026-09-23", place: "上海·衡山和集" },
  { name: "设计系统开放日", tag: "数字设计", date: "2026-09-27", place: "上海·西岸创意园" },
];
const content = `设计一个单页中文活动清单，标题为“九月设计现场”，服务想参加线下设计活动的年轻设计师。只列出以下三场活动，每场完整保留名称、标签、日期、地点文字：\n${events.map(event => `- ${event.name}；标签：${event.tag}；日期：${event.date}；地点：${event.place}`).join("\n")}\n每场活动的最外层条目添加 data-event-row，作为不显示在页面上的检查标记。只完成这张内容完整的页面设计，无需报名、搜索、登录、数据库或额外页面。使用恰好一个 HTML 入口，兼容 1270px 桌面和 390px 手机屏幕，文字清晰且无横向溢出。先记录设计方案，再制作、真实渲染检查并提交原生 HTML App。使用离线本地资源，不添加 CDN、网络字体或外部图片，不询问问题。`;
const scenarios = [
  { id: "swiss", style: "瑞士国际主义排版", intent: `${content}\n视觉方向：瑞士国际主义排版（Swiss International Typographic Style）。使用严谨网格、非对称构图、清晰字体层级和克制色彩，体现理性、秩序感与编辑设计。` },
  { id: "neubrutalism", style: "新粗野主义", intent: `${content}\n视觉方向：新粗野主义（Neubrutalism）。使用大胆色块、明显黑色边框、硬边阴影和富有个性的字体构图，体现活力与独立创作气质。` },
].filter(scenario => !process.env.CANVAS_UI_UX_PRO_MAX_CASE || scenario.id === process.env.CANVAS_UI_UX_PRO_MAX_CASE);
const hash = (value: string | Buffer) => `sha256:${createHash("sha256").update(value).digest("hex")}`;
const json = (path: string, value: unknown) => writeFile(path, JSON.stringify(value, null, 2));

async function saveInspection(directory: string, prefix: string, inspection: HtmlAppInspection) {
  await json(join(directory, `${prefix}.json`), { ...inspection, screenshots: inspection.screenshots.map(({ base64, ...image }) => { void base64; return image; }) });
  for (const image of inspection.screenshots) await writeFile(join(directory, `${prefix}-${image.label}.png`), Buffer.from(image.base64, "base64"));
}

async function verifyViewport(document: HtmlPrototypeDocument, id: string, directory: string, width: number, browser: Browser, inspector: HttpHtmlAppInspector) {
  const viewport = { width, height: width === 390 ? 844 : 850 }, html = renderHtmlPrototypeHtml(document);
  const page = await browser.newPage({ viewport, reducedMotion: "reduce" });
  page.setDefaultTimeout(15_000);
  const runtimeErrors: string[] = [], failedResources: string[] = [], remoteResources: string[] = [];
  page.on("pageerror", error => runtimeErrors.push(error.message));
  page.on("requestfailed", request => failedResources.push(`${request.resourceType()}: ${request.failure()?.errorText ?? "failed"}`));
  page.on("request", request => { if (/^https?:/u.test(request.url())) remoteResources.push(request.url().split("?")[0]!); });
  try {
    const inspection = await inspector.inspect({ inspectionId: `ui-ux-final-${id}-${width}`, html, htmlContentHash: hash(html), viewport, probes: [] });
    await saveInspection(directory, `final-inspection-${width}`, inspection);
    await page.setContent(html);
    await page.locator('#canvas-html-app[data-canvas-html-ready="true"]').waitFor();
    const frame = await (await page.locator("#canvas-html-app").elementHandle())!.contentFrame();
    assert.ok(frame);
    await frame.evaluate(async () => { await globalThis.document.fonts.ready; await Promise.allSettled([...globalThis.document.images].map(image => image.decode())); });
    const metrics = await frame.evaluate<{ text: string; rows: Array<{ text: string }>; overflow: number; clippedText: unknown[]; brokenImages: unknown[]; failedFonts: string[] }>(`(() => {
      const doc = globalThis.document;
      const visible = element => { const rect = element.getBoundingClientRect(), style = getComputedStyle(element); return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden"; };
      const describe = element => { const style = getComputedStyle(element), rect = element.getBoundingClientRect(); return { tag: element.tagName, text: element.textContent?.trim().slice(0, 120), x: rect.x, y: rect.y, width: rect.width, height: rect.height, font: style.fontFamily, fontSize: style.fontSize, weight: style.fontWeight, color: style.color, background: style.backgroundColor, border: style.border, radius: style.borderRadius, shadow: style.boxShadow }; };
      return {
        title: doc.title, language: doc.documentElement.lang, text: doc.body.innerText,
        body: describe(doc.body), headings: [...doc.querySelectorAll("h1,h2")].filter(visible).map(describe),
        rows: [...doc.querySelectorAll("[data-event-row]")].filter(visible).map(element => ({ ...describe(element), text: element.textContent?.trim() ?? "" })),
        overflow: doc.documentElement.scrollWidth - doc.documentElement.clientWidth,
        clippedText: [...doc.querySelectorAll("h1,h2,h3,p,span,time")].filter(visible).filter(element => ["hidden", "clip"].includes(getComputedStyle(element).overflowX) && element.scrollWidth > element.clientWidth + 2).map(describe),
        brokenImages: [...doc.images].filter(image => visible(image) && (!image.complete || image.naturalWidth === 0)).map(image => ({ alt: image.alt })),
        failedFonts: [...doc.fonts].filter(font => font.status === "error").map(font => font.family),
      };
    })()`);
    await page.screenshot({ path: join(directory, `final-${width}.png`), animations: "disabled" });
    const maximumScroll = await frame.evaluate(() => Math.max(0, globalThis.document.documentElement.scrollHeight - globalThis.document.documentElement.clientHeight));
    for (let top = viewport.height - 96, part = 1; maximumScroll > 0; top += viewport.height - 96, part++) {
      const offset = Math.min(top, maximumScroll);
      await frame.evaluate(async offset => { scrollTo({ top: offset, behavior: "instant" }); await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); }, offset);
      await page.screenshot({ path: join(directory, `final-${width}-scroll-${part}.png`), animations: "disabled" });
      if (offset === maximumScroll) break;
    }
    await json(join(directory, `dom-${width}.json`), { ...metrics, runtimeErrors, failedResources, remoteResources });
    assert.equal(metrics.rows.length, 3, "Exactly three visible event rows are required");
    for (const event of events) {
      const row = metrics.rows.find(row => row.text.includes(event.name));
      assert.ok(row, `Missing event: ${event.name}`);
      for (const value of Object.values(event)) assert.ok(row.text.includes(value), `Missing event detail: ${value}`);
    }
    assert.ok(metrics.text.replace(/\s+/gu, "").includes("九月设计现场"));
    assert.ok(metrics.overflow <= 2, `Horizontal overflow: ${metrics.overflow}px`);
    assert.deepEqual(metrics.clippedText, []); assert.deepEqual(metrics.brokenImages, []); assert.deepEqual(metrics.failedFonts, []);
    assert.deepEqual(runtimeErrors, []); assert.deepEqual(failedResources, []); assert.deepEqual(remoteResources, []);
    assert.equal(await page.locator("#canvas-html-app").getAttribute("data-canvas-html-error"), null);
    assert.equal(inspection.findings.filter(finding => finding.severity === "error").length, 0);
    return { width, status: "passed", metrics, findings: inspection.findings, checks: ["all three events and their exact details are visible", "no horizontal overflow or clipped text", "no broken images, failed fonts, resource requests or runtime errors"] };
  } catch (error) {
    await page.screenshot({ path: join(directory, `failure-${width}.png`), animations: "disabled" }).catch(() => undefined);
    return { width, status: "failed", error: error instanceof Error ? error.message : String(error) };
  } finally { await page.close(); }
}

async function runScenario(scenario: typeof scenarios[number], token: string, browser: Browser, inspector: HttpHtmlAppInspector) {
  const directory = join(output, scenario.id); await mkdir(directory, { recursive: true });
  const previous = verifyExisting ? JSON.parse(await readFile(join(directory, "result.json"), "utf8")) as Record<string, unknown> : undefined;
  if (previous) { await mkdir(join(directory, "verification-attempts"), { recursive: true }); await json(join(directory, "verification-attempts", `${new Date().toISOString().replace(/[:.]/gu, "-")}.json`), previous); }
  const report: Record<string, unknown> = { ...previous, id: scenario.id, style: scenario.style, model, status: "running", ...(verifyExisting ? { verificationStartedAt: new Date().toISOString() } : { startedAt: new Date().toISOString() }), inference: "real GitHub Copilot", verificationMode: verifyExisting ? "unchanged saved source; no model call" : "live generation", visualReview: "pending rendered review" };
  delete report.error;
  const save = () => json(join(directory, "result.json"), report);
  const toolEvents: unknown[] = [], designCalls: unknown[] = [];
  let inspectionNumber = 0, evidence = Promise.resolve();
  await json(join(directory, "request.json"), scenario); await save();
  const provider = new CopilotPrototypeGenerationProvider({ model, tokenProvider: async () => token, timeoutMs: 600_000,
    createClient(configuration) {
      const client = new CopilotClient(configuration), create = client.createSession.bind(client);
      client.createSession = sessionConfig => create({ ...sessionConfig,
        tools: sessionConfig.tools?.map(tool => ({ ...tool, handler: tool.handler === undefined ? undefined : async (args, invocation) => {
          const result = await tool.handler!(args, invocation);
          if (tool.name === "plan_canvas_design") { designCalls.push({ at: new Date().toISOString(), args, result }); await json(join(directory, "design-tool-calls.json"), designCalls); }
          return result;
        } })),
        onEvent(event) { sessionConfig.onEvent?.(event); if (event.type === "tool.execution_start") { const name = nativeToolName(event.data.mcpToolName ?? event.data.toolName); toolEvents.push({ at: new Date().toISOString(), name }); console.log(`TOOL ${scenario.id} ${name}`); } },
      }); return client;
    },
    htmlAppInspector: { async inspect(input) {
      const prefix = `generation-inspection-${String(++inspectionNumber).padStart(3, "0")}-${input.viewport.width}`;
      await writeFile(join(directory, `${prefix}-input.html`), input.html);
      const result = await inspector.inspect(input); await saveInspection(directory, prefix, result);
      console.log(`INSPECT ${scenario.id} ${input.viewport.width}px errors=${result.findings.filter(finding => finding.severity === "error").length}`);
      return result;
    } },
  });
  try {
    console.log(`${verifyExisting ? "VERIFY" : "GENERATE"} ${scenario.id}`);
    const result = verifyExisting ? { document: JSON.parse(await readFile(join(directory, "document.json"), "utf8")) as HtmlPrototypeDocument, designBrief: JSON.parse(await readFile(join(directory, "design-brief.json"), "utf8")) } : await provider.generate({ kind: "web", purpose: "design", prototypeId: `ui-ux-pro-max-${scenario.id}`, intent: scenario.intent, now: new Date().toISOString(), signal: AbortSignal.timeout(600_000),
      onProgress(progress) { const snapshot = structuredClone(progress); evidence = evidence.then(async () => { await json(join(directory, "progress.json"), snapshot); if (snapshot.pagePreview) await json(join(directory, "published-candidate.json"), snapshot.pagePreview.document); }); void evidence.catch(() => undefined); },
      onInteraction: async interaction => { if (interaction.kind === "permission") return { kind: "permission", approved: true }; throw new Error(`Unexpected clarification: ${interaction.question}`); },
    });
    await evidence; assert.equal(result.document.kind, "html"); assert.ok(result.designBrief);
    const document = result.document as HtmlPrototypeDocument;
    if (verifyExisting) assert.equal(hash(JSON.stringify(document)), previous?.sourceSha256, "Reverification must preserve the actual generated source");
    await json(join(directory, "document.json"), document); await json(join(directory, "design-brief.json"), result.designBrief);
    const fileHashes = [];
    for (const file of document.files) { const path = resolve(directory, "source", file.path); assert.ok(path.startsWith(resolve(directory, "source") + sep)); await mkdir(dirname(path), { recursive: true }); await writeFile(path, file.content); fileHashes.push({ path: file.path, sha256: hash(file.content) }); }
    await json(join(directory, "source-files.json"), fileHashes); await writeFile(join(directory, "app.html"), renderHtmlPrototypeHtml(document));
    report.sourceSha256 = hash(JSON.stringify(document)); report.designBrief = result.designBrief;
    if (!verifyExisting) report.generationInspections = inspectionNumber;
    const plans = verifyExisting ? await readFile(join(directory, "design-tool-calls.json"), "utf8") : JSON.stringify(designCalls);
    assert.match(plans, /UI UX Pro Max/iu, "The actual design tool response must include the integrated library context");
    const license = document.files.find(file => file.path === "canvas-assets/ui-ux-pro-max-LICENSE.txt");
    assert.ok(license, "The generated artifact must include the UI UX Pro Max license");
    assert.equal(license.content, UI_UX_PRO_MAX_LICENSE, "The distributed license must match the upstream export byte for byte");
    assert.equal(document.files.filter(file => /\.html$/iu.test(file.path)).length, 1, "The comparison uses a single HTML page");
    report.license = { path: license.path, sha256: hash(license.content), matchesUpstreamExport: true };
    const checks = [];
    for (const width of [1270, 390]) { const check = await verifyViewport(document, scenario.id, directory, width, browser, inspector); checks.push(check); report.checks = checks; await save(); console.log(`VERIFY ${scenario.id} ${width}px ${check.status}${"error" in check ? `: ${check.error}` : ""}`); }
    report.status = checks.every(check => check.status === "passed") ? "render-and-content-pass" : "failed";
  } catch (error) { report.status = "failed"; report.error = error instanceof Error ? error.message : String(error); console.log(`FAIL ${scenario.id}: ${report.error}`); }
  finally { await evidence.catch(() => undefined); report.finishedAt = new Date().toISOString(); if (!verifyExisting) await json(join(directory, "tool-events.json"), toolEvents); await save(); }
  return report;
}

async function main() {
  assert.ok(scenarios.length, "Choose a known style case"); await mkdir(output, { recursive: true });
  const token = verifyExisting ? "" : process.env.CANVAS_COPILOT_TEST_TOKEN?.trim() || execFileSync("gh", ["auth", "token", "--hostname", "github.com"], { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }).trim();
  const previousSummary = verifyExisting ? JSON.parse(await readFile(join(output, "summary.json"), "utf8")) as { account?: string } : undefined;
  const account = verifyExisting ? previousSummary?.account : execFileSync("gh", ["api", "user", "--jq", ".login"], { encoding: "utf8", windowsHide: true, env: { ...process.env, GH_TOKEN: token }, stdio: ["ignore", "pipe", "ignore"] }).trim();
  const local = await createCopilotLiveRenderer();
  const inspector = new HttpHtmlAppInspector({ baseUrl: local.configuration.baseUrl, tokenFile: "acceptance-memory-token", readToken: async () => local.configuration.token, timeoutMs: 90_000 });
  const { chromium } = createRequire(join(root, "apps/browser-runner/package.json"))("playwright") as typeof import("../apps/browser-runner/node_modules/playwright/index.js");
  const browser = await chromium.launch({ headless: true, executablePath: resolveChromium() });
  try {
    if (preflight) {
      const html = renderHtmlPrototypeHtml({ schemaVersion: 1, kind: "html", prototypeId: "ui-ux-preflight", name: "Renderer preflight", preset: "web", defaultViewport: { width: 390, height: 844 }, entrypoint: "index.html", createdAt: "2026-09-15", updatedAt: "2026-09-15", files: [{ path: "index.html", content: '<!doctype html><html lang="zh-CN"><head><title>渲染预检</title></head><body><h1>渲染环境可用</h1></body></html>' }] });
      const inspection = await inspector.inspect({ inspectionId: "ui-ux-preflight", html, htmlContentHash: hash(html), viewport: { width: 390, height: 844 }, probes: [] });
      assert.equal(inspection.findings.filter(finding => finding.severity === "error").length, 0);
      await json(join(output, "preflight.json"), { at: new Date().toISOString(), account, rendererUrl: local.configuration.baseUrl, renderer: inspection.rendererVersion, screenshots: inspection.screenshots.length, realModelCalls: 0, productionChanged: false });
      console.log("PREFLIGHT PASS: authenticated account and real local Chromium inspection; no model call"); return;
    }
    const reports = [];
    for (const scenario of scenarios) reports.push(await runScenario(scenario, token, browser, inspector));
    await json(join(output, "summary.json"), { at: new Date().toISOString(), account, model, source: UI_UX_PRO_MAX_SOURCE, rendererUrl: local.configuration.baseUrl, inference: "real GitHub Copilot", productionChanged: false, scope: "real provider design planning, generation, portable license, desktop/mobile Chromium rendering and visible content", notTested: ["production OAuth authorization flow", "database persistence", "complete Canvas product UI E2E", "interactive business workflows"], cases: reports, visualReview: "pending human/agent rendered review; DOM checks do not establish visual quality" });
    if (reports.some(report => report.status !== "render-and-content-pass")) process.exitCode = 1;
  } finally { await browser.close(); await local.close(); }
}
main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });

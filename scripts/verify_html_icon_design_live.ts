/** Real Copilot icon-selection acceptance. Run from the repository root; --preflight makes no model call. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
import { CopilotClient } from "@github/copilot-sdk";
import type { Browser, Page } from "../apps/browser-runner/node_modules/playwright/index.js";
import { CopilotPrototypeGenerationProvider } from "../packages/product-runtime/src/copilot-prototype-generation-provider.js";
import { nativeToolName } from "../packages/product-runtime/src/copilot-tool-policy.js";
import { parseHtmlAppDesignBrief } from "../packages/product-runtime/src/html-app-design.js";
import { HTML_DESIGN_ASSET_GUIDANCE } from "../packages/product-runtime/src/html-design-assets.js";
import { HttpHtmlAppInspector, type HtmlAppInspection, type HtmlAppInspectionProbe } from "../packages/product-runtime/src/html-app-inspector.js";
import { renderHtmlPrototypeHtml, type HtmlPrototypeDocument } from "../packages/prototype-artifacts/src/index.js";
import { createCopilotLiveRenderer } from "./copilot-live-workspace.js";
import { resolveChromium } from "./a24-acceptance/cdp.js";

const root = resolve(process.cwd()), output = resolve(root, process.env.CANVAS_ICON_TEST_OUTPUT ?? "output/html-icon-design/live");
const model = process.env.CANVAS_HTML_TEST_MODEL ?? "gpt-5.6-sol";
const verifyExisting = process.argv.includes("--verify-existing"), preflight = process.argv.includes("--preflight");
const finish = "Use exactly one HTML entrypoint. Keep the scope small and local, with no external assets or network dependencies, no server claims, and no extra pages. All main actions must work at 1280px and 390px without horizontal overflow. Record the design brief, build, inspect and submit the actual native HTML App. Finish without questions. The IDs and data attributes below are acceptance hooks, not extra product content.";
const scenarios = [
  { id: "dispatch", kind: "web" as const, intent: `Create Waypoint Dispatch, a precise, dense logistics tracking tool for a dispatcher scanning shipments and opening shipment details. Choose a mature visual identity suitable for operational use. Show six shipment rows marked data-shipment-row: WP-1042 Acorn Studio (delayed), WP-1043 Boreal Supply (in transit), WP-1044 Atlas Books (delivered), WP-1045 Copper Works (delayed), WP-1046 Boreal Supply (in transit), WP-1047 Drift Goods (delivered). Give each useful origin, destination, ETA and package information. A labelled text input #shipment-search filters shipment ID or customer, a native select #status-filter offers values all, delayed, in-transit, delivered, and the filters combine. The integer #visible-count always matches visible rows. Show a useful #shipment-empty message for no matches. #open-shipment on WP-1042 opens #shipment-detail with its actual customer, route, delay reason and a small tracking history. #close-detail returns to the list preserving filters. Clearly label this as local sample data. ${finish}` },
  { id: "care", kind: "mobile" as const, intent: `Create Luma Care, a calm editorial appointment-request page for an independent wellness practice, designed primarily for phone use. Let typography and white space carry the identity. Explain one 30-minute consultation with practitioner Dr. Maya Chen, priced at $45, on 22 September 2026 in Asia/Shanghai time. Three available times are 09:00, 11:00 and 14:00. Use labelled native radios named visit-time and values 09:00, 11:00, 14:00, with 09:00 selected initially. A labelled #patient-name input and #book-visit button create a local request summary in #booking-confirmation containing the entered name, selected time, date, practitioner and price. An empty name must show visible feedback in #booking-error and must not confirm. #cancel-visit cancels the local request and restores the populated form, allowing the user to choose a different time and request again. Clearly explain that this is an offline request preview and no real appointment is sent. ${finish}` },
].filter(item => !process.env.CANVAS_ICON_TEST_CASE || item.id === process.env.CANVAS_ICON_TEST_CASE);

const hash = (value: string | Buffer) => `sha256:${createHash("sha256").update(value).digest("hex")}`;
const json = (path: string, value: unknown) => writeFile(path, JSON.stringify(value, null, 2));
function probes(id: string): HtmlAppInspectionProbe[] {
  return id === "dispatch" ? [
    { type: "fill", selector: "#shipment-search", value: "Acorn" }, { type: "click", selector: "#open-shipment" },
    { type: "click", selector: "#close-detail" }, { type: "fill", selector: "#shipment-search", value: "" },
  ] : [{ type: "fill", selector: "#patient-name", value: "Alex Chen" }, { type: "click", selector: "#book-visit" }, { type: "click", selector: "#cancel-visit" }];
}
async function saveInspection(directory: string, prefix: string, inspection: HtmlAppInspection) {
  await json(join(directory, `${prefix}.json`), { ...inspection, screenshots: inspection.screenshots.map(({ base64, ...image }) => { void base64; return image; }) });
  for (const image of inspection.screenshots) await writeFile(join(directory, `${prefix}-${image.label}.png`), Buffer.from(image.base64, "base64"));
}

async function verifyFlow(page: Page, id: string, directory: string, width: number) {
  const app = page.frameLocator("#canvas-html-app");
  const checks: string[] = [];
  if (id === "dispatch") {
    const rows = () => app.locator("[data-shipment-row]:visible").count();
    const count = async () => Number((await app.locator("#visible-count").innerText()).trim());
    assert.equal(await rows(), 6); assert.equal(await count(), 6);
    await app.locator("#shipment-search").fill("Boreal"); assert.equal(await rows(), 2); assert.equal(await count(), 2);
    await app.locator("#status-filter").selectOption("delayed"); assert.equal(await rows(), 0); assert.equal(await count(), 0);
    await app.locator("#shipment-empty").filter({ hasText: /\S/u }).waitFor();
    await app.locator("#shipment-search").fill(""); assert.equal(await rows(), 2); assert.equal(await count(), 2); checks.push("search and status filters combine with truthful counts and empty feedback");
    await app.locator("#open-shipment").click(); await app.locator("#shipment-detail").waitFor();
    assert.match(await app.locator("#shipment-detail").innerText(), /Acorn Studio/u);
    await page.screenshot({ path: join(directory, `detail-${width}.png`), animations: "disabled" });
    await app.locator("#close-detail").click(); assert.equal(await app.locator("#status-filter").inputValue(), "delayed"); assert.equal(await rows(), 2); checks.push("shipment details match selection and close preserves filters");
    await app.locator("#status-filter").selectOption("all"); assert.equal(await rows(), 6); assert.equal(await count(), 6);
  } else {
    await app.locator("#book-visit").click(); await app.locator("#booking-error").filter({ hasText: /\S/u }).waitFor();
    assert.equal(await app.locator("#booking-confirmation").isVisible(), false); checks.push("empty name is rejected with visible feedback");
    await app.locator("#patient-name").fill("Alex Chen"); await app.locator('input[name="visit-time"][value="11:00"]').check();
    await app.locator("#book-visit").click(); await app.locator("#booking-confirmation").waitFor();
    let confirmation = await app.locator("#booking-confirmation").innerText();
    for (const value of ["Alex Chen", "11:00", "Maya Chen", "45", "2026"]) assert.ok(confirmation.includes(value), `Missing confirmation value ${value}`);
    await page.screenshot({ path: join(directory, `confirmation-${width}.png`), animations: "disabled" });
    await app.locator("#cancel-visit").click(); assert.equal(await app.locator("#patient-name").inputValue(), "Alex Chen");
    await app.locator('input[name="visit-time"][value="14:00"]').check(); await app.locator("#book-visit").click();
    confirmation = await app.locator("#booking-confirmation").innerText(); assert.ok(confirmation.includes("14:00")); assert.ok(!confirmation.includes("11:00")); checks.push("request summary is truthful; cancellation preserves fields and resubmission updates time");
  }
  return checks;
}

async function verifyViewport(document: HtmlPrototypeDocument, id: string, directory: string, width: number, browser: Browser, inspector: HttpHtmlAppInspector) {
  const viewport = { width, height: width === 390 ? 844 : 800 }, html = renderHtmlPrototypeHtml(document);
  const page = await browser.newPage({ viewport, reducedMotion: "reduce" }); page.setDefaultTimeout(10_000);
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  try {
    const inspection = await inspector.inspect({ inspectionId: `icons-final-${id}-${width}`, html, htmlContentHash: hash(html), viewport, probes: probes(id) });
    await saveInspection(directory, `final-inspection-${width}`, inspection);
    await page.setContent(html); await page.locator('#canvas-html-app[data-canvas-html-ready="true"]').waitFor();
    const frame = await (await page.locator("#canvas-html-app").elementHandle())!.contentFrame(); assert.ok(frame);
    await frame.evaluate(async () => { await globalThis.document.fonts.ready; await Promise.allSettled([...globalThis.document.images].map(image => image.decode())); });
    const inventory = await frame.evaluate(() => {
      const visibleElements = [...globalThis.document.querySelectorAll("body *")].filter(element => { const rect = element.getBoundingClientRect(), style = getComputedStyle(element); return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden"; });
      const items = visibleElements.filter(element => element.tagName === "svg" || element.tagName === "IMG" || getComputedStyle(element).maskImage !== "none").map(element => {
        const rect = element.getBoundingClientRect(), style = getComputedStyle(element), control = element.closest("button,a,[role=button],label");
        return { tag: element.tagName, width: rect.width, height: rect.height, alt: element.getAttribute("alt"), ariaHidden: element.getAttribute("aria-hidden"), mask: style.maskImage !== "none", color: style.color, strokeWidth: style.strokeWidth, controlName: control ? (control.getAttribute("aria-label") || control.getAttribute("title") || control.textContent || "").replace(/\s+/gu, " ").trim() : null, nearbyText: (element.parentElement?.textContent || "").trim().slice(0, 100) };
      });
      const unnamedControls = visibleElements.filter(element => element.matches("button,a,[role=button]") && !(element.getAttribute("aria-label") || element.getAttribute("title") || element.textContent || "").trim() && ![...element.querySelectorAll("img")].some(image => Boolean(image.alt.trim()))).map(element => element.outerHTML.slice(0, 500));
      return { items, unnamedControls, brokenImages: [...globalThis.document.images].filter(image => visibleElements.includes(image) && (!image.complete || image.naturalWidth === 0)).map(image => ({ alt: image.alt })), overflow: globalThis.document.documentElement.scrollWidth - globalThis.document.documentElement.clientWidth };
    });
    await json(join(directory, `rendered-icon-inventory-${width}.json`), inventory);
    await page.screenshot({ path: join(directory, `final-${width}.png`), animations: "disabled" });
    const maximumScroll = await frame.evaluate(() => Math.max(0, globalThis.document.documentElement.scrollHeight - globalThis.document.documentElement.clientHeight));
    for (let top = viewport.height - 96, part = 1; maximumScroll > 0; top += viewport.height - 96, part++) {
      const offset = Math.min(top, maximumScroll); await frame.evaluate(async offset => { scrollTo({ top: offset, behavior: "instant" }); await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); }, offset);
      await page.screenshot({ path: join(directory, `final-${width}-scroll-${part}.png`), animations: "disabled" }); if (offset === maximumScroll) break;
    }
    await frame.evaluate(() => scrollTo(0, 0));
    assert.ok(inventory.overflow <= 2, `Horizontal overflow: ${inventory.overflow}px`); assert.deepEqual(inventory.brokenImages, []); assert.deepEqual(inventory.unnamedControls, []);
    const checks = await verifyFlow(page, id, directory, width);
    assert.deepEqual(errors, []); assert.equal(await page.locator("#canvas-html-app").getAttribute("data-canvas-html-error"), null);
    assert.ok(inspection.probes.every(probe => probe.status === "passed")); assert.equal(inspection.findings.filter(finding => finding.severity === "error").length, 0);
    return { width, status: "passed", checks, inventory, findings: inspection.findings };
  } catch (error) {
    await page.screenshot({ path: join(directory, `failure-${width}.png`), animations: "disabled" }).catch(() => undefined);
    return { width, status: "failed", error: error instanceof Error ? error.message : String(error) };
  } finally { await page.close(); }
}

async function runScenario(scenario: typeof scenarios[number], token: string, browser: Browser, inspector: HttpHtmlAppInspector) {
  const directory = join(output, scenario.id); await mkdir(directory, { recursive: true });
  const previous = verifyExisting ? JSON.parse(await readFile(join(directory, "result.json"), "utf8")) as Record<string, unknown> : undefined;
  if (previous) { await mkdir(join(directory, "verification-attempts"), { recursive: true }); await json(join(directory, "verification-attempts", `${new Date().toISOString().replace(/[:.]/gu, "-")}.json`), previous); }
  const report: Record<string, unknown> = { ...previous, id: scenario.id, model, status: "running", ...(verifyExisting ? { verificationStartedAt: new Date().toISOString() } : { startedAt: new Date().toISOString() }), inference: "real GitHub Copilot", verificationMode: verifyExisting ? "unchanged saved source; no model call" : "live generation", visualReview: "pending rendered review" };
  delete report.error;
  const save = () => json(join(directory, "result.json"), report);
  const events: unknown[] = []; let inspectionNumber = 0, evidence = Promise.resolve();
  await json(join(directory, "request.json"), scenario); await save();
  const provider = new CopilotPrototypeGenerationProvider({ model, tokenProvider: async () => token, timeoutMs: 600_000,
    createClient(configuration) {
      const client = new CopilotClient(configuration), create = client.createSession.bind(client);
      client.createSession = sessionConfig => create({ ...sessionConfig,
        tools: sessionConfig.tools?.map(tool => ({ ...tool, handler: tool.handler === undefined ? undefined : async (args, invocation) => {
          const result = await tool.handler!(args, invocation);
          if (tool.name === "plan_canvas_design" && typeof result === "object" && result !== null && "resultType" in result && result.resultType === "success") await json(join(directory, "design-brief.json"), parseHtmlAppDesignBrief(args));
          if (/icon/iu.test(tool.name) || /icon-catalog|Unknown portable icon/iu.test(JSON.stringify({ args, result }))) await json(join(directory, `icon-tool-${String(events.length).padStart(3, "0")}.json`), { name: tool.name, args, result });
          return result;
        } })),
        onEvent(event) { sessionConfig.onEvent?.(event); if (event.type === "tool.execution_start") { const name = nativeToolName(event.data.mcpToolName ?? event.data.toolName); events.push({ at: new Date().toISOString(), name }); console.log(`TOOL ${scenario.id} ${name}`); } },
      }); return client;
    },
    htmlAppInspector: { async inspect(input) {
      const prefix = `generation-inspection-${String(++inspectionNumber).padStart(3, "0")}-${input.viewport.width}`;
      await writeFile(join(directory, `${prefix}-input.html`), input.html); await json(join(directory, `${prefix}-request.json`), { ...input, html: undefined, signal: undefined });
      const result = await inspector.inspect(input); await saveInspection(directory, prefix, result); console.log(`INSPECT ${scenario.id} ${prefix} errors=${result.findings.filter(finding => finding.severity === "error").length}`); return result;
    } },
  });
  try {
    console.log(`${verifyExisting ? "VERIFY" : "GENERATE"} ${scenario.id}`);
    const result = verifyExisting ? { document: JSON.parse(await readFile(join(directory, "document.json"), "utf8")) as HtmlPrototypeDocument, designBrief: JSON.parse(await readFile(join(directory, "design-brief.json"), "utf8")) } : await provider.generate({ kind: scenario.kind, prototypeId: `icon-acceptance-${scenario.id}`, intent: scenario.intent, now: new Date().toISOString(), signal: AbortSignal.timeout(600_000),
      onProgress(progress) { const snapshot = structuredClone(progress); evidence = evidence.then(async () => { await json(join(directory, "progress.json"), snapshot); if (snapshot.pagePreview) await json(join(directory, "published-candidate.json"), snapshot.pagePreview.document); }); void evidence.catch(() => undefined); },
      onInteraction: async interaction => { if (interaction.kind === "permission") return { kind: "permission", approved: true }; throw new Error(`Unexpected clarification: ${interaction.question}`); },
    });
    await evidence; assert.equal(result.document.kind, "html"); assert.ok(result.designBrief); const document = result.document as HtmlPrototypeDocument;
    if (verifyExisting) assert.equal(hash(JSON.stringify(document)), previous?.sourceSha256, "Reverification must keep the original live source unchanged");
    await json(join(directory, "document.json"), document); await json(join(directory, "design-brief.json"), result.designBrief);
    const fileHashes = [];
    for (const file of document.files) { const path = resolve(directory, "source", file.path); assert.ok(path.startsWith(resolve(directory, "source") + sep)); await mkdir(dirname(path), { recursive: true }); await writeFile(path, file.content); fileHashes.push({ path: file.path, sha256: hash(file.content) }); }
    await json(join(directory, "source-files.json"), fileHashes); await writeFile(join(directory, "app.html"), renderHtmlPrototypeHtml(document));
    const iconFiles = document.files.filter(file => /^canvas-assets\/icons\/[^/]+\.svg$/u.test(file.path)).map(file => file.path);
    const sourceReferences = document.files.filter(file => !file.path.startsWith("canvas-assets/")).map(file => ({ path: file.path, references: [...file.content.matchAll(/canvas-assets\/icons\/[a-z0-9-]+\.svg/gu)].map(match => match[0]) }));
    await json(join(directory, "source-icon-inventory.json"), { iconFiles, uniqueIconCount: iconFiles.length, sourceReferences });
    report.sourceSha256 = hash(JSON.stringify(document)); report.designBrief = result.designBrief; report.uniqueIconCount = iconFiles.length; if (!verifyExisting) report.generationInspections = inspectionNumber;
    const checks = [];
    for (const width of [1280, 390]) { const check = await verifyViewport(document, scenario.id, directory, width, browser, inspector); checks.push(check); report.checks = checks; await save(); console.log(`VERIFY ${scenario.id} ${width}px ${check.status}${"error" in check ? `: ${check.error}` : ""}`); }
    report.status = checks.every(check => check.status === "passed") ? "functional-pass" : "failed";
  } catch (error) { report.status = "failed"; report.error = error instanceof Error ? error.message : String(error); console.log(`FAIL ${scenario.id}: ${report.error}`); }
  finally { await evidence.catch(() => undefined); report.finishedAt = new Date().toISOString(); if (!verifyExisting) await json(join(directory, "tool-events.json"), events); await save(); }
  return report;
}

async function main() {
  assert.ok(scenarios.length, "Choose a known acceptance scenario"); await mkdir(output, { recursive: true });
  const token = verifyExisting ? "" : process.env.CANVAS_COPILOT_TEST_TOKEN?.trim() || execFileSync("gh", ["auth", "token", "--hostname", "github.com"], { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }).trim();
  const previousSummary = verifyExisting ? JSON.parse(await readFile(join(output, "summary.json"), "utf8")) as { account?: string; assetGuidanceSha256?: string } : undefined;
  const account = verifyExisting ? previousSummary?.account : execFileSync("gh", ["api", "user", "--jq", ".login"], { encoding: "utf8", windowsHide: true, env: { ...process.env, GH_TOKEN: token }, stdio: ["ignore", "pipe", "ignore"] }).trim();
  const local = await createCopilotLiveRenderer();
  const inspector = new HttpHtmlAppInspector({ baseUrl: local.configuration.baseUrl, tokenFile: "acceptance-memory-token", readToken: async () => local.configuration.token, timeoutMs: 90_000 });
  const { chromium } = createRequire(join(root, "apps/browser-runner/package.json"))("playwright") as typeof import("../apps/browser-runner/node_modules/playwright/index.js");
  const browser = await chromium.launch({ headless: true, executablePath: resolveChromium() });
  try {
    if (preflight) {
      const html = renderHtmlPrototypeHtml({ schemaVersion: 1, kind: "html", prototypeId: "icon-renderer-preflight", name: "Icon renderer preflight", preset: "web", defaultViewport: { width: 390, height: 844 }, entrypoint: "index.html", createdAt: "2026-09-15", updatedAt: "2026-09-15", files: [{ path: "index.html", content: '<!doctype html><html lang="en"><head><title>Icon renderer preflight</title></head><body><h1>Renderer ready</h1><button type="button">Inspect</button></body></html>' }] });
      const inspection = await inspector.inspect({ inspectionId: "icons-preflight", html, htmlContentHash: hash(html), viewport: { width: 390, height: 844 }, probes: [] });
      await json(join(output, "preflight.json"), { at: new Date().toISOString(), account, rendererUrl: local.configuration.baseUrl, renderer: inspection.rendererVersion, screenshots: inspection.screenshots.length, realModelCalls: 0, productionChanged: false }); console.log("PREFLIGHT PASS: authenticated account and real local Chromium inspection; no model call"); return;
    }
    if (!verifyExisting) await writeFile(join(output, "asset-guidance.txt"), HTML_DESIGN_ASSET_GUIDANCE);
    const reports = await Promise.all(scenarios.map(scenario => runScenario(scenario, token, browser, inspector)));
    await json(join(output, "summary.json"), { account, model, at: new Date().toISOString(), rendererUrl: local.configuration.baseUrl, inference: "real GitHub Copilot", productionChanged: false, assetGuidanceSha256: previousSummary?.assetGuidanceSha256 ?? hash(HTML_DESIGN_ASSET_GUIDANCE), cases: reports, visualReview: "pending rendered review; functional-pass is not visual approval" });
    if (reports.some(report => report.status !== "functional-pass")) process.exitCode = 1;
  } finally { await browser.close(); await local.close(); }
}
main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });

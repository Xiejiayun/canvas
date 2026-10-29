/** Real-model visual acceptance across distinct product briefs. Run from the repository root. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve, join } from "node:path";
import { CopilotPrototypeGenerationProvider } from "../packages/product-runtime/src/copilot-prototype-generation-provider.js";
import { HttpHtmlAppInspector } from "../packages/product-runtime/src/html-app-inspector.js";
import { renderHtmlPrototypeHtml, type HtmlPrototypeDocument } from "../packages/prototype-artifacts/src/index.js";
import { createCopilotLiveRenderer } from "./copilot-live-workspace.js";
import { inspectImageBytes } from "../packages/product-runtime/src/workflow-image-provider.js";
import { parsePrototypeGenerationImages } from "../packages/product-runtime/src/generation-images.js";

const root = resolve(process.cwd());
const output = resolve(root, "output/html-app-quality/scenarios");
const scenarios = [
  { id: "fieldnotes", name: "Fieldnotes", kind: "web" as const,
    intent: "Create Fieldnotes, an independent online bookshop specializing in architecture, travel and visual culture. Make a complete distinctive storefront with meaningful book-cover artwork that works offline, clear prices, browse/search, a useful book detail view and a local shopping bag. Choose a coherent premium visual direction appropriate for a small design-led bookshop. Use a single HTML entrypoint with responsive views, not multiple HTML pages. Provide at least six different books. The first book's Add to bag button must have id add-to-bag and increase the integer inside id bag-count from zero to one; the shopper must see a useful updated bag. Search input id book-search must filter titles. Include proper labels and visible empty-search feedback. No real checkout/payment or external service is required; make local actions honest. Finish the whole App without questions; use original or bundled assets and no external network.",
    button: "#add-to-bag", counter: "#bag-count", before: "0", after: "1" },
  { id: "morrow", name: "Morrow", kind: "web" as const,
    intent: "Create Morrow, a boutique countryside hotel room-selection and booking-request App. Create a finished visual identity suited to a quiet high-end retreat, with useful room imagery or original illustration, three realistic room options and clear nightly prices. Use one HTML entrypoint and responsive views. Make guest count, dates, room selection and a local reservation review work with visible validation and a clear final request summary. The primary button with id start-reservation opens a booking form containing an input with id guest-name and visible label Guest name. A button with id review-reservation must show the entered guest name inside id reservation-summary after a valid form submission. Default any remaining required dates/guests to valid values so the flow works by entering a name. Do not claim a real booking/payment occurred. Work offline and finish without questions.",
    button: "#start-reservation", field: "#guest-name", submit: "#review-reservation", summary: "#reservation-summary" },
  { id: "huanhuan", name: "缓缓", kind: "mobile" as const,
    intent: "做一个叫‘缓缓’的中文习惯记录 App，适合希望减轻压力、建立小习惯的普通用户。请自行选择有辨识度而且成熟的视觉设计，完成今天的习惯、周进度、添加习惯和一条有用的回顾反馈。所有文案与日期使用中文，避免空泛鸡汤。它要在手机上自然易用，在桌面上也有合适的布局，用一个 HTML 入口实现不同视图。初始显示四个有具体名字的习惯；已完成数字位于 id completed-count，初始为0；第一个习惯的完成按钮 id complete-habit，点击后数字变1并有可见完成状态，可以撤销。添加习惯输入 id habit-name，提交按钮 id add-habit，添加后在列表显示输入名称。交互仅在本地运行，不要求服务器同步。请直接完成，不提问题，不依赖外部网络。",
    button: "#complete-habit", counter: "#completed-count", before: "0", after: "1" },
].filter(scenario => !process.env.CANVAS_QUALITY_SCENARIO || scenario.id === process.env.CANVAS_QUALITY_SCENARIO);
assert.ok(scenarios.length > 0, "Choose a known acceptance scenario.");
const editSource = process.env.CANVAS_QUALITY_EDIT_SOURCE;
const editInstructions = process.env.CANVAS_QUALITY_EDIT_INSTRUCTIONS;
if (editSource || editInstructions) assert.ok(editSource && editInstructions && scenarios.length === 1, "Refinement requires one scenario, its original document and explicit edit instructions.");

async function main() {
  await mkdir(output, { recursive: true });
  const token = process.env.CANVAS_COPILOT_TEST_TOKEN?.trim() || (await promisify(execFile)("gh", ["auth", "token", "--hostname", "github.com"], { windowsHide: true })).stdout.trim();
  const model = process.env.CANVAS_HTML_TEST_MODEL ?? "gpt-5.6-sol";
  const editDocument = editSource ? JSON.parse(await readFile(resolve(editSource), "utf8")) as HtmlPrototypeDocument : undefined;
  const imagePath = process.env.CANVAS_QUALITY_IMAGE_ASSET;
  const imageBytes = imagePath ? await readFile(resolve(imagePath)) : undefined;
  const image = imageBytes ? inspectImageBytes(imageBytes) : undefined;
  const referenceImages = imageBytes && image ? parsePrototypeGenerationImages([{ revisionId: `local-asset:${createHash("sha256").update(imageBytes).digest("hex").slice(0, 24)}`, name: "Supplied landscape photo", role: "asset", mediaType: image.mediaType, width: image.width, height: image.height, base64: imageBytes.toString("base64") }]) : [];
  const runnerUrl = process.env.CANVAS_QUALITY_RENDERER_URL;
  const local = runnerUrl ? undefined : await createCopilotLiveRenderer();
  const httpFailures = new Map<string, { status: number; body: string }>();
  const inspector = new HttpHtmlAppInspector({ baseUrl: runnerUrl ?? local!.configuration.baseUrl, timeoutMs: 60_000,
    tokenFile: runnerUrl ? resolve(root, "output/html-app-quality/runtime/inspector-token") : "acceptance-memory-token",
    fetchImpl: async (url, init) => {
      const response = await fetch(url, init);
      if (!response.ok) {
        const inspectionId = (JSON.parse(String(init?.body)) as { inspectionId: string }).inspectionId;
        httpFailures.set(inspectionId, { status: response.status, body: (await response.clone().text()).slice(0, 16_000) });
      }
      return response;
    },
    ...(local === undefined ? {} : { readToken: async () => local.configuration.token }) });
  const { chromium } = createRequire(resolve(root, "apps/browser-runner/package.json"))("playwright") as typeof import("../apps/browser-runner/node_modules/playwright/index.js");
  const browser = await chromium.launch({ headless: true });
  try {
    for (const scenario of scenarios) {
      const directory = join(output, scenario.id); await mkdir(directory, { recursive: true });
      const report: Record<string, unknown> = { status: "running", scenario: scenario.id, model, startedAt: new Date().toISOString(), inference: "real GitHub Copilot", mode: editDocument ? "live-refinement" : "live-generation", ...(editDocument ? { previousSourceSha256: createHash("sha256").update(JSON.stringify(editDocument)).digest("hex") } : {}), checks: [] };
      const save = async () => writeFile(join(directory, "result.json"), JSON.stringify(report, null, 2));
      await save(); console.log(`GENERATE ${scenario.id}`);
      let sequence = 0, inspectionAttempts = 0;
      let progressEvidence = Promise.resolve();
      const provider = new CopilotPrototypeGenerationProvider({ tokenProvider: async () => token, model, timeoutMs: 600_000,
        htmlAppInspector: { async inspect(input) {
          const attemptPrefix = `inspection-${String(++inspectionAttempts).padStart(3, "0")}-${input.viewport.width}`;
          report.inspectionAttempts = inspectionAttempts;
          // Persist the exact rendered input before any renderer or model failure can clean its workspace.
          await writeFile(join(directory, `${attemptPrefix}-input.html`), input.html);
          await writeFile(join(directory, `${attemptPrefix}-request.json`), JSON.stringify({ inspectionId: input.inspectionId, htmlContentHash: input.htmlContentHash, viewport: input.viewport, probes: input.probes ?? [] }, null, 2));
          await save();
          let result;
          try { result = await inspector.inspect(input); }
          catch (error) {
            const failure = { inspectionId: input.inspectionId, htmlContentHash: input.htmlContentHash, error: error instanceof Error ? error.message : String(error), http: httpFailures.get(input.inspectionId) };
            await writeFile(join(directory, `${attemptPrefix}-failure.json`), JSON.stringify(failure, null, 2));
            httpFailures.delete(input.inspectionId);
            console.log(`INSPECT FAILED ${scenario.id} ${attemptPrefix}: ${failure.error}`);
            throw error;
          }
          report.renderer = result.rendererVersion;
          const prefix = `review-${String(++sequence).padStart(3, "0")}-${input.viewport.width}`;
          await writeFile(join(directory, `${prefix}.json`), JSON.stringify({ ...result, screenshots: result.screenshots.map(({ base64: _base64, ...rest }) => { void _base64; return rest; }) }, null, 2));
          for (const screenshot of result.screenshots) await writeFile(join(directory, `${prefix}-${screenshot.label}.png`), Buffer.from(screenshot.base64, "base64"));
          console.log(`INSPECT ${scenario.id} ${prefix} errors=${result.findings.filter(finding => finding.severity === "error").length} warnings=${result.findings.filter(finding => finding.severity === "warning").length} probes=${result.probes.length}`);
          return result;
        } },
      });
      try {
        const result = await provider.generate({ kind: scenario.kind, prototypeId: editDocument?.prototypeId ?? `quality-${scenario.id}`, intent: editInstructions ?? scenario.intent, now: new Date().toISOString(),
          ...(editDocument ? { artifactEdit: { document: editDocument, scope: "prototype" as const, semanticObjectIds: [] } } : {}),
          ...(referenceImages.length ? { referenceImages } : {}),
          onProgress(progress) {
            const evidence = structuredClone(progress);
            progressEvidence = progressEvidence.then(async () => {
              await writeFile(join(directory, "progress.json"), JSON.stringify({ steps: evidence.steps, tools: evidence.tools, pages: evidence.pages }, null, 2));
              if (evidence.pagePreview !== undefined) {
                await writeFile(join(directory, "debug-candidate.json"), JSON.stringify(evidence.pagePreview.document, null, 2));
                await writeFile(join(directory, "published-candidate.json"), JSON.stringify({ pageId: evidence.pagePreview.pageId, document: evidence.pagePreview.document, source: "most recent published page preview; inspect input HTML captures any subsequent revisions" }, null, 2));
              }
            });
            void progressEvidence.catch(() => undefined);
          } });
        await progressEvidence;
        assert.equal(result.document.kind, "html"); const document = result.document as HtmlPrototypeDocument;
        assert.ok(sequence >= 2, "Generation must actually inspect both responsive viewports.");
        await writeFile(join(directory, "document.json"), JSON.stringify(document, null, 2));
        const html = renderHtmlPrototypeHtml(document); await writeFile(join(directory, "app.html"), html);
        report.sourceSha256 = createHash("sha256").update(JSON.stringify(document)).digest("hex"); report.inspections = sequence;
        for (const width of [1280, 390, 320]) {
          const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
          const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
          try {
            await page.setContent(html); await page.locator('#canvas-html-app[data-canvas-html-ready="true"]').waitFor({ timeout: 30_000 });
            const app = page.frameLocator("#canvas-html-app");
            await app.locator("body").evaluate(async () => { await document.fonts.ready; await Promise.allSettled([...document.images].map(image => image.decode())); });
            const overflow = await app.locator("html").evaluate(element => element.scrollWidth - element.clientWidth);
            assert.ok(overflow <= 2, `${scenario.id} overflows at ${width}px by ${overflow}px`);
            await page.screenshot({ path: join(directory, `final-${width}.png`), animations: "disabled" });
            if (scenario.counter) assert.equal((await app.locator(scenario.counter).innerText()).trim(), scenario.before);
            await app.locator(scenario.button).click();
            if (scenario.counter) assert.equal((await app.locator(scenario.counter).innerText()).trim(), scenario.after, "Primary action must increment exactly once");
            if (scenario.field) {
              await app.locator(scenario.field).fill("Alex Chen"); await app.locator(scenario.submit!).click();
              await app.locator(scenario.summary!).filter({ hasText: "Alex Chen" }).waitFor();
            }
            if (scenario.id === "huanhuan") {
              await app.locator(scenario.button).click();
              assert.equal((await app.locator(scenario.counter!).innerText()).trim(), "0", "Habit completion must be reversible");
              const habit = app.locator("#habit-name");
              if (!await habit.isVisible()) await app.getByRole("button", { name: /^(?:添加(?:习惯)?|新增(?:习惯)?)$/ }).first().click();
              await habit.fill("午后散步十分钟"); await app.locator("#add-habit").click();
              await app.getByText("午后散步十分钟", { exact: true }).waitFor();
            }
            if (scenario.id === "fieldnotes") {
              const search = app.locator("#book-search");
              if (!await search.isVisible()) await app.getByRole("button", { name: /search/i }).first().click();
              await search.fill("zzzz-unavailable-title-20260914");
              await app.getByText(/no (books|results|titles)|nothing found|no matches/i).first().waitFor();
              await search.fill(""); await app.locator("#add-to-bag").waitFor();
            }
            await page.screenshot({ path: join(directory, `interaction-${width}.png`), animations: "disabled" });
            assert.deepEqual(errors, []); assert.equal(await page.locator("#canvas-html-app").getAttribute("data-canvas-html-error"), null);
            (report.checks as unknown[]).push({ width, overflow, primaryInteraction: "passed", runtimeErrors: errors });
            await save(); console.log(`PASS ${scenario.id} ${width}px primary flow`);
          } finally { await page.close(); }
        }
        report.status = "passed"; report.finishedAt = new Date().toISOString(); await save();
      } catch (error) { await progressEvidence.catch(() => undefined); report.status = "failed"; report.error = error instanceof Error ? error.message : String(error); await save(); throw error; }
    }
  } finally { await browser.close(); await local?.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });

/** Real Copilot design generalization. Test directions are inputs, never production style presets. */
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
import { HttpHtmlAppInspector, type HtmlAppInspection, type HtmlAppInspectionProbe } from "../packages/product-runtime/src/html-app-inspector.js";
import { parseHtmlAppDesignBrief } from "../packages/product-runtime/src/html-app-design.js";
import { renderHtmlPrototypeHtml, type HtmlPrototypeDocument } from "../packages/prototype-artifacts/src/index.js";

const root = resolve(process.cwd()), output = resolve(root, process.env.CANVAS_DIVERSITY_OUTPUT ?? "output/html-app-quality/diversity");
const rendererUrl = process.env.CANVAS_DIVERSITY_RENDERER_URL ?? "http://127.0.0.1:13204";
const model = process.env.CANVAS_HTML_TEST_MODEL ?? "gpt-5.6-sol";
const verifyExisting = process.argv.includes("--verify-existing");
const shared = `Create a complete local release-checklist App named Launchboard for a small software team. Use exactly one HTML entrypoint and responsive browser layout. Initial checklist has exactly these five rows: Verify build artifact (open), Review release notes (completed), Confirm database backup (open), Run smoke tests (open), Notify support team (completed). Show completed and total integer counts in #release-count and #total-count, initially 2 and 5. Use a visible native progress element #completion-progress with max=100 and value=Math.round(completed/total*100), initially 40. Each task row has data-task-row, a visible task name and a native checkbox. The Verify build artifact checkbox has id task-verify. Provide labelled filter buttons #filter-all, #filter-open and #filter-completed. Filtering changes visible rows only and keeps counts truthful. Provide a labelled text input #task-name and submit button #add-task. Adding a nonempty task makes an open row, clears the input, switches to All, increases total and preserves completed count. An empty submit must not add a row and shows a useful message in #task-error. Completing and undoing tasks updates all filters, counts and progress consistently. All main actions must remain usable at 1280px and 390px with no horizontal overflow. These IDs are acceptance hooks, not extra product content.`;
const finish = "Choose and record the design brief before source work. Build, inspect and submit the actual native HTML App with working interactions. Finish without questions, external research, remote assets, npm or backend promises. Use only the requested small scope; do not add charts, billing, unrelated dashboards or extra pages.";
const cases = [
  { id: "dark-technical", kind: "web" as const, family: "checklist", intent: `${shared}\nVisual direction: a dark, dense professional technical release tool. Favor compact aligned rows, an information-rich utilitarian hierarchy and deliberate monospace details where useful. The result should feel operational and precise. ${finish}` },
  { id: "swiss-editorial", kind: "web" as const, family: "checklist", intent: `${shared}\nVisual direction: a bold editorial composition inspired by Swiss graphic design. Use an assertive typographic hierarchy and disciplined grid, with few rounded corners. Express the same small checklist through composition and type rather than decorative dashboard cards. ${finish}` },
  { id: "native-mobile-list", kind: "mobile" as const, family: "checklist", intent: `${shared}\nVisual direction: an understated native-feeling mobile utility built around a clear list. Prioritize familiar touch interactions, readable hierarchy and restrained surfaces; adapt thoughtfully to desktop. ${finish}` },
  { id: "arena-unprompted", kind: "web" as const, family: "esports", intent: `Create Arena Ledger, an offline esports tournament schedule for fans deciding what to watch and saving matches. No visual reference or style is supplied: choose the design independently for this audience and job. Use a single HTML entrypoint with six match rows marked data-match-row: Nova vs Vortex (live), Pulse vs Atlas, Nova vs Ember, Titan vs Apex, Reign vs Vector, Orbit vs Summit. Place the matches on 20–21 September 2026 and clearly label Asia/Shanghai time. Give useful tournament, start-time and best-of information. A labelled #match-search filters team names, a visible #saved-count starts at 0, and the first match's #favorite-match button toggles aria-pressed and its saved state. #show-saved shows only saved matches and #show-all restores all matches. A useful #match-empty message appears when search or saved filtering has no results. The first match's #match-detail button opens #match-detail-panel with Nova and Vortex and match details; #close-detail returns to the schedule without losing search/saved state. Save/unsave, filter and detail views must agree. Use honest fixed fixture status, not a claim of a live server feed. Make the whole job work at 1280px and 390px without overflow. ${finish}` },
].filter(item => !process.env.CANVAS_DIVERSITY_CASE || item.id === process.env.CANVAS_DIVERSITY_CASE);

function hash(value: string | Buffer): string { return `sha256:${createHash("sha256").update(value).digest("hex")}`; }
function probes(family: string): HtmlAppInspectionProbe[] {
  return family === "checklist" ? [
    { type: "click", selector: "#task-verify" }, { type: "click", selector: "#filter-open" }, { type: "click", selector: "#filter-completed" },
    { type: "fill", selector: "#task-name", value: "Verify rollback plan" }, { type: "click", selector: "#add-task" },
    { type: "click", selector: "#filter-open" }, { type: "click", selector: "#filter-all" }, { type: "click", selector: "#task-verify" },
  ] : [
    { type: "click", selector: "#favorite-match" }, { type: "click", selector: "#show-saved" }, { type: "click", selector: "#show-all" },
    { type: "fill", selector: "#match-search", value: "no-match-20260914" }, { type: "fill", selector: "#match-search", value: "" },
    { type: "click", selector: "#match-detail" }, { type: "click", selector: "#close-detail" }, { type: "click", selector: "#favorite-match" },
  ];
}

async function writeInspection(directory: string, prefix: string, result: HtmlAppInspection) {
  await writeFile(join(directory, `${prefix}.json`), JSON.stringify({ ...result, screenshots: result.screenshots.map(({ base64, ...image }) => { void base64; return image; }) }, null, 2));
  for (const image of result.screenshots) await writeFile(join(directory, `${prefix}-${image.label}.png`), Buffer.from(image.base64, "base64"));
}

async function verifyFlow(page: Page, family: string, directory: string, width: number) {
  const app = page.frameLocator("#canvas-html-app");
  const count = async (selector: string) => Number((await app.locator(selector).innerText()).trim());
  const visible = async (selector: string) => app.locator(`${selector}:visible`).count();
  const checks: string[] = [];
  if (family === "checklist") {
    const progress = async () => Number(await app.locator("#completion-progress").getAttribute("value"));
    assert.equal(await count("#release-count"), 2); assert.equal(await count("#total-count"), 5); assert.equal(await progress(), 40); assert.equal(await visible("[data-task-row]"), 5);
    await app.locator("#task-verify").check();
    assert.equal(await count("#release-count"), 3); assert.equal(await progress(), 60); checks.push("complete updates totals and progress");
    await app.locator("#filter-open").click(); assert.equal(await visible("[data-task-row]"), 2);
    await app.locator("#filter-completed").click(); assert.equal(await visible("[data-task-row]"), 3); checks.push("open and completed filters match state");
    await app.locator("#task-name").fill("Verify rollback plan"); await app.locator("#add-task").click();
    assert.equal(await count("#total-count"), 6); assert.equal(await count("#release-count"), 3); assert.equal(await progress(), 50);
    assert.equal(await visible("[data-task-row]"), 6); assert.equal(await app.locator("#task-name").inputValue(), "");
    assert.equal(await app.locator("[data-task-row]").filter({ hasText: "Verify rollback plan" }).count(), 1); checks.push("add from filtered view adds exactly one open task and returns to All");
    await app.locator("#filter-open").click(); assert.equal(await visible("[data-task-row]"), 3);
    await app.locator("#filter-all").click(); await app.locator("#task-verify").uncheck();
    assert.equal(await count("#release-count"), 2); assert.equal(await progress(), 33); checks.push("undo updates derived progress");
    await app.locator("#add-task").click(); assert.equal(await count("#total-count"), 6); await app.locator("#task-error").filter({ hasText: /\S/ }).waitFor(); checks.push("empty submission is rejected visibly");
  } else {
    assert.equal(await visible("[data-match-row]"), 6); assert.equal(await count("#saved-count"), 0);
    await app.locator("#favorite-match").click(); assert.equal(await count("#saved-count"), 1); assert.equal(await app.locator("#favorite-match").getAttribute("aria-pressed"), "true");
    await app.locator("#show-saved").click(); assert.equal(await visible("[data-match-row]"), 1);
    await app.locator("#show-all").click(); assert.equal(await visible("[data-match-row]"), 6); checks.push("saved filtering agrees with favorite state");
    await app.locator("#match-search").fill("Nova"); assert.equal(await visible("[data-match-row]"), 2);
    await app.locator("#match-search").fill("no-match-20260914"); assert.equal(await visible("[data-match-row]"), 0); await app.locator("#match-empty").filter({ hasText: /\S/ }).waitFor();
    await app.locator("#match-search").fill(""); assert.equal(await visible("[data-match-row]"), 6); checks.push("team search and empty state are correct");
    await app.locator("#match-detail").click(); await app.locator("#match-detail-panel").waitFor();
    assert.match(await app.locator("#match-detail-panel").innerText(), /Nova/); assert.match(await app.locator("#match-detail-panel").innerText(), /Vortex/);
    await app.locator("#close-detail").click(); assert.equal(await count("#saved-count"), 1); assert.equal(await visible("[data-match-row]"), 6);
    await app.locator("#favorite-match").click(); assert.equal(await count("#saved-count"), 0); await app.locator("#show-saved").click(); assert.equal(await visible("[data-match-row]"), 0);
    await app.locator("#match-empty").filter({ hasText: /\S/ }).waitFor(); checks.push("details preserve state and unsave updates empty saved view");
  }
  await page.screenshot({ path: join(directory, `verified-flow-${width}.png`), animations: "disabled" });
  return checks;
}

async function runCase(scenario: typeof cases[number], token: string, inspector: HttpHtmlAppInspector, browser: Browser) {
  const directory = join(output, scenario.id); await mkdir(directory, { recursive: true });
  const previous = verifyExisting ? JSON.parse(await readFile(join(directory, "result.json"), "utf8")) as Record<string, unknown> : undefined;
  const report: Record<string, unknown> = { ...previous, id: scenario.id, family: scenario.family, model, rendererUrl, inference: "real GitHub Copilot", ...(verifyExisting ? { verificationStartedAt: new Date().toISOString() } : { startedAt: new Date().toISOString() }), status: "running", visualReview: "pending rendered review", checks: [] };
  delete report.error;
  const save = async () => writeFile(join(directory, "result.json"), JSON.stringify(report, null, 2));
  await writeFile(join(directory, "request.json"), JSON.stringify(scenario, null, 2)); await save();
  let evidence = Promise.resolve(), inspectionNumber = 0, briefAccepted = false;
  const tools: Array<{ at: string; name: string; type: string }> = [];
  const provider = new CopilotPrototypeGenerationProvider({ model, tokenProvider: async () => token, timeoutMs: 900_000,
    createClient(configuration) {
      const client = new CopilotClient(configuration), create = client.createSession.bind(client);
      client.createSession = sessionConfig => create({ ...sessionConfig,
        tools: sessionConfig.tools?.map(tool => ({ ...tool, handler: tool.handler === undefined ? undefined : async (args, invocation) => {
          const result = await tool.handler!(args, invocation);
          if (tool.name === "plan_canvas_design" && typeof result === "object" && result !== null && "resultType" in result && result.resultType === "success") {
            const brief = parseHtmlAppDesignBrief(args); briefAccepted = true;
            await writeFile(join(directory, "design-brief.json"), JSON.stringify(brief, null, 2));
          }
          return result;
        } })),
        onEvent(event) {
          sessionConfig.onEvent?.(event);
          if (event.type === "tool.execution_start") tools.push({ at: new Date().toISOString(), name: nativeToolName(event.data.mcpToolName ?? event.data.toolName), type: event.type });
        },
      }); return client;
    },
    htmlAppInspector: { async inspect(input) {
      const prefix = `generation-inspection-${String(++inspectionNumber).padStart(3, "0")}-${input.viewport.width}`;
      await writeFile(join(directory, `${prefix}-input.html`), input.html);
      await writeFile(join(directory, `${prefix}-request.json`), JSON.stringify({ ...input, html: undefined, signal: undefined }, null, 2));
      try { const result = await inspector.inspect(input); await writeInspection(directory, prefix, result); console.log(`INSPECT ${scenario.id} ${prefix} errors=${result.findings.filter(item => item.severity === "error").length}`); return result; }
      catch (error) { await writeFile(join(directory, `${prefix}-failure.json`), JSON.stringify({ error: error instanceof Error ? error.message : String(error) })); throw error; }
    } },
  });
  try {
    console.log(`${verifyExisting ? "VERIFY EXISTING" : "GENERATE"} ${scenario.id}`);
    if (verifyExisting) briefAccepted = true;
    const result = verifyExisting ? { document: JSON.parse(await readFile(join(directory, "document.json"), "utf8")) as HtmlPrototypeDocument, designBrief: JSON.parse(await readFile(join(directory, "design-brief.json"), "utf8")) } : await provider.generate({ kind: scenario.kind, prototypeId: `diversity-${scenario.id}`, intent: scenario.intent, now: new Date().toISOString(), signal: AbortSignal.timeout(900_000),
      onProgress(update) { const snapshot = structuredClone(update); evidence = evidence.then(async () => {
        await writeFile(join(directory, "progress.json"), JSON.stringify(snapshot, null, 2));
        if (snapshot.pagePreview) await writeFile(join(directory, "published-candidate.json"), JSON.stringify(snapshot.pagePreview.document, null, 2));
      }); void evidence.catch(() => undefined); },
      onInteraction: async interaction => { if (interaction.kind === "permission") return { kind: "permission", approved: true }; throw new Error(`Unexpected clarification in fully specified test: ${interaction.question}`); },
    });
    await evidence; assert.equal(result.document.kind, "html"); const document = result.document as HtmlPrototypeDocument;
    if (verifyExisting) assert.equal(hash(JSON.stringify(document)), previous?.sourceSha256, "Reverification must use the unchanged live-generated source");
    assert.ok(briefAccepted && result.designBrief, "The real session must record its design brief before publication");
    await writeFile(join(directory, "design-brief.json"), JSON.stringify(result.designBrief, null, 2));
    await writeFile(join(directory, "document.json"), JSON.stringify(document, null, 2));
    const fileHashes = [];
    for (const file of document.files) { const path = resolve(directory, "source", file.path); assert.ok(path.startsWith(resolve(directory, "source") + sep)); await mkdir(dirname(path), { recursive: true }); await writeFile(path, file.content); assert.equal(await readFile(path, "utf8"), file.content); fileHashes.push({ path: file.path, sha256: hash(file.content) }); }
    await writeFile(join(directory, "source-files.json"), JSON.stringify(fileHashes, null, 2));
    const html = renderHtmlPrototypeHtml(document); await writeFile(join(directory, "app.html"), html);
    report.sourceSha256 = hash(JSON.stringify(document)); report.designBrief = result.designBrief; if (!verifyExisting) report.generationInspections = inspectionNumber;
    for (const width of [1280, 390]) {
      const viewport = { width, height: width === 390 ? 844 : 800 };
      const inspection = await inspector.inspect({ inspectionId: `diversity-final-${scenario.id}-${width}`, html, htmlContentHash: hash(html), viewport, probes: probes(scenario.family) });
      await writeInspection(directory, `final-inspection-${width}`, inspection);
      const page = await browser.newPage({ viewport, reducedMotion: "reduce" }); const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message)); page.setDefaultTimeout(10_000);
      try {
        await page.setContent(html); await page.locator('#canvas-html-app[data-canvas-html-ready="true"]').waitFor();
        const frame = await (await page.locator("#canvas-html-app").elementHandle())!.contentFrame(); assert.ok(frame);
        await frame.evaluate(async () => { await globalThis.document.fonts.ready; await Promise.allSettled([...globalThis.document.images].map(image => image.decode())); });
        const metrics = await frame.evaluate(() => { const heading = globalThis.document.querySelector("h1"), style = heading ? getComputedStyle(heading) : undefined; return { bodyBackground: getComputedStyle(globalThis.document.body).backgroundColor, bodyFont: getComputedStyle(globalThis.document.body).fontFamily, headingFont: style?.fontFamily, headingSize: style?.fontSize, headingWeight: style?.fontWeight, overflow: globalThis.document.documentElement.scrollWidth - globalThis.document.documentElement.clientWidth }; });
        await page.screenshot({ path: join(directory, `final-${width}.png`), animations: "disabled" });
        assert.ok(metrics.overflow <= 2, `Horizontal overflow ${metrics.overflow}px`);
        const checks = await verifyFlow(page, scenario.family, directory, width);
        assert.deepEqual(errors, []); assert.equal(await page.locator("#canvas-html-app").getAttribute("data-canvas-html-error"), null);
        assert.ok(inspection.probes.every(probe => probe.status === "passed"));
        assert.equal(inspection.findings.filter(finding => finding.severity === "error").length, 0);
        (report.checks as unknown[]).push({ width, status: "passed", metrics, checks, inspectionFindings: inspection.findings }); await save(); console.log(`PASS ${scenario.id} ${width}px shared flow`);
      } catch (error) {
        await page.screenshot({ path: join(directory, `failure-${width}.png`), animations: "disabled" }).catch(() => undefined);
        (report.checks as unknown[]).push({ width, status: "failed", error: error instanceof Error ? error.message : String(error) });
        await save(); console.log(`FAIL ${scenario.id} ${width}px: ${error instanceof Error ? error.message : String(error)}`);
      }
      finally { await page.close(); }
    }
    report.status = (report.checks as Array<{ status: string }>).every(check => check.status === "passed") ? "functional-pass" : "failed";
  } catch (error) { report.status = "failed"; report.error = error instanceof Error ? error.message : String(error); console.log(`FAIL ${scenario.id}: ${report.error}`); }
  finally { await evidence.catch(() => undefined); report.finishedAt = new Date().toISOString(); if (!verifyExisting) await writeFile(join(directory, "tool-events.json"), JSON.stringify(tools, null, 2)); await save(); }
  return report;
}

async function main() {
  assert.ok(cases.length); await mkdir(output, { recursive: true });
  const token = verifyExisting ? "" : process.env.CANVAS_COPILOT_TEST_TOKEN?.trim() || execFileSync("gh", ["auth", "token", "--hostname", "github.com"], { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }).trim();
  const account = verifyExisting ? "unchanged saved live sources; no model call" : execFileSync("gh", ["api", "user", "--jq", ".login"], { encoding: "utf8", windowsHide: true, env: { ...process.env, GH_TOKEN: token }, stdio: ["ignore", "pipe", "ignore"] }).trim();
  const inspector = new HttpHtmlAppInspector({ baseUrl: rendererUrl, tokenFile: join(root, "output/html-app-quality/runtime/inspector-token"), timeoutMs: 90_000 });
  const { chromium } = createRequire(join(root, "apps/browser-runner/package.json"))("playwright") as typeof import("../apps/browser-runner/node_modules/playwright/index.js");
  const browser = await chromium.launch({ headless: true });
  const reports: Record<string, unknown>[] = []; let next = 0;
  const previousSummary = verifyExisting ? JSON.parse(await readFile(join(output, "summary.json"), "utf8")) as { account?: string; cases?: Record<string, unknown>[] } : undefined;
  const save = () => writeFile(join(output, "summary.json"), JSON.stringify({ model, account: previousSummary?.account ?? account, rendererUrl, productionChanged: false,
    cases: [...(previousSummary?.cases ?? []).filter(item => !reports.some(report => report.id === item.id)), ...reports], visualReview: "pending rendered comparison" }, null, 2));
  try { await Promise.all(Array.from({ length: 2 }, async () => { for (;;) { const scenario = cases[next++]; if (!scenario) return; reports.push(await runCase(scenario, token, inspector, browser)); await save(); } })); }
  finally { await browser.close(); await save(); }
  if (reports.some(report => report.status !== "functional-pass")) process.exitCode = 1;
}
main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });

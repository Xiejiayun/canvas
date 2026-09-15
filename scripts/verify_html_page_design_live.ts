/** Real purpose acceptance: auto-classified page designs, then an explicit prototype edit. */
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
import { HttpHtmlAppInspector, type HtmlAppInspection } from "../packages/product-runtime/src/html-app-inspector.js";
import { parseHtmlAppDesignBrief, parseHtmlAppPagePlan } from "../packages/product-runtime/src/html-app-design.js";
import type { PrototypeGenerationInput, PrototypeGenerationResult } from "../packages/product-runtime/src/prototype-generation-provider.js";
import { renderHtmlPrototypeHtml, type HtmlPrototypeDocument } from "../packages/prototype-artifacts/src/index.js";

const root = resolve(process.cwd()), output = join(root, "output/html-app-quality/page-design");
const rendererUrl = process.env.CANVAS_DESIGN_RENDERER_URL ?? "http://127.0.0.1:13204";
const model = process.env.CANVAS_HTML_TEST_MODEL ?? "gpt-5.6-sol";
const reuseDesign = process.argv.includes("--reuse-design"), verifyExisting = process.argv.includes("--verify-existing");
const entrypoints = ["index.html", "session.html", "register.html"];
const designIntent = `Design a complete three-page workshop website UI draft called Open Studio. This request is for detailed page designs and finished page content. Presentational static CTA and form controls are acceptable at this stage. Choose an independent, coherent visual direction suited to designers considering a practical workshop; no style preset or visual reference is supplied. Make meaningful compositions with actual copy, refined typography and responsive layouts at 1280px and 390px. Use exactly three real HTML pages with shared local design assets: index.html (Workshop overview), session.html (Session details), register.html (Registration). Plan every page's actual required content and composition before authoring it. Do not simulate extra transactions or add unrelated pages.
The workshop title is Design Systems, by Open Studio, on 24 September 2026 at 14:00 Asia/Shanghai, lasting 90 minutes, free, with 24 places. index.html must include the title, a concise value proposition about turning scattered interface decisions into a coherent reusable system, all event facts, and three learning outcomes: Audit an interface; Define reusable foundations; Build a component checklist. Include primary CTA Reserve a place and secondary View session details.
session.html must include the same title and event facts, speaker Lin Chen with the honest supplied bio 'Product designer helping small teams create consistent interfaces.', and agenda: 14:00 Interface audit; 14:25 Foundations and tokens; 15:00 Component checklist; 15:30 Close. Include a preparation note to bring one interface screenshot, CTA Reserve a place and a return link Workshop overview.
register.html must include the same event title and facts, a compact session summary, labelled Full name and Email fields, preferred session format options Live workshop and Recording only, a Submit registration button, a return link Session details, and the honest note 'This draft does not reserve a real place.' No backend, actual email, payment, signup, live countdown or online availability is promised.
Use complete original page copy, not lorem ipsum. Keep local files portable and fully offline. Record the design brief, detailed page plans, and publish all three pages in order; inspect every page at desktop and phone sizes. Finish without questions, remote research, npm or external assets.`;
const prototypeIntent = `Switch this existing Open Studio page design to an interactive local prototype. Preserve its three HTML page paths, identity, creation time, visual direction, layout, copy and all existing image/font/icon assets. Retain the complete content on every page. Add only the behavior needed for this small journey. Workshop overview's View session details navigates to session.html, Reserve a place links navigate to register.html, and return links navigate correctly. On register.html, Full name and Email are required and invalid or empty input shows a useful visible role=alert message without confirming. Preferred session format offers Live workshop and Recording only. A valid Submit registration updates a visible role=status confirmation with the entered name, email, chosen format, Design Systems and 24 September 2026, and honestly explains that this is a local demo with no real reservation or email. Provide Edit registration to reopen the populated form; changing the format and resubmitting must update the confirmation, not show stale values. No backend or persistence after reload is required. Keep all controls usable at 1280px and 390px, preserve original source paths/assets, inspect all three pages and these critical states, and submit the actual edited App without questions.`;
const hash = (value: string) => `sha256:${createHash("sha256").update(value).digest("hex")}`;
const json = async (path: string, value: unknown) => writeFile(path, JSON.stringify(value, null, 2));
async function saveInspection(directory: string, prefix: string, inspection: HtmlAppInspection) {
  await json(join(directory, `${prefix}.json`), { ...inspection, screenshots: inspection.screenshots.map(({ base64, ...item }) => { void base64; return item; }) });
  for (const screenshot of inspection.screenshots) await writeFile(join(directory, `${prefix}-${screenshot.label}.png`), Buffer.from(screenshot.base64, "base64"));
}
async function settled(page: Page, entrypoint?: string) {
  await page.locator(`#canvas-html-app[data-canvas-html-ready="true"]${entrypoint ? `[data-canvas-html-path="${entrypoint}"]` : ""}`).waitFor({ timeout: 20_000 });
  await page.frameLocator("#canvas-html-app").locator("body").evaluate(async () => { await document.fonts.ready; await Promise.allSettled([...document.images].map(image => image.decode())); });
}
async function generate(mode: "design" | "prototype", token: string, inspector: HttpHtmlAppInspector, original?: HtmlPrototypeDocument) {
  const directory = join(output, mode); await mkdir(directory, { recursive: true });
  const request: PrototypeGenerationInput = { kind: "web", prototypeId: original?.prototypeId ?? "purpose-open-studio", intent: mode === "design" ? designIntent : prototypeIntent, now: new Date().toISOString(),
    ...(original ? { purpose: "prototype", artifactEdit: { document: original, scope: "prototype", semanticObjectIds: [] } } : {}) };
  await json(join(directory, "request.json"), request);
  let sequence = 0, progressEvidence = Promise.resolve();
  const events: unknown[] = [], inspections: Array<{ entrypoint: string; width: number; probes?: unknown[]; accepted: boolean }> = [];
  const provider = new CopilotPrototypeGenerationProvider({ model, timeoutMs: 900_000, tokenProvider: async () => token,
    createClient(configuration) {
      const client = new CopilotClient(configuration), create = client.createSession.bind(client);
      client.createSession = options => create({ ...options, tools: options.tools?.map(tool => ({ ...tool, handler: tool.handler === undefined ? undefined : async (args, invocation) => {
        const result = await tool.handler!(args, invocation), accepted = typeof result === "object" && result !== null && "resultType" in result && result.resultType === "success";
        if (accepted && tool.name === "plan_canvas_design") await json(join(directory, "accepted-design-brief.json"), parseHtmlAppDesignBrief(args));
        if (accepted && tool.name === "plan_canvas_pages") await json(join(directory, "accepted-page-plan.json"), args);
        if (tool.name === "inspect_canvas_app") { const input = args as { entrypoint: string; width: number; probes?: unknown[] }; inspections.push({ ...input, accepted }); await json(join(directory, "model-inspection-coverage.json"), inspections); }
        return result;
      } })), onEvent(event) { options.onEvent?.(event); if (event.type === "tool.execution_start") events.push({ at: new Date().toISOString(), name: nativeToolName(event.data.mcpToolName ?? event.data.toolName) }); } });
      return client;
    },
    htmlAppInspector: { async inspect(input) { const prefix = `generation-inspection-${String(++sequence).padStart(3, "0")}-${input.viewport.width}`;
      await writeFile(join(directory, `${prefix}-input.html`), input.html); await json(join(directory, `${prefix}-request.json`), { ...input, html: undefined, signal: undefined });
      try { const result = await inspector.inspect(input); await saveInspection(directory, prefix, result); console.log(`INSPECT ${mode} ${prefix} probes=${result.probes.length} errors=${result.findings.filter(item => item.severity === "error").length}`); return result; }
      catch (error) { await json(join(directory, `${prefix}-failure.json`), { error: String(error) }); throw error; }
    } },
  });
  console.log(`GENERATE ${mode}: ${mode === "design" ? "purpose omitted; real model must infer design" : "explicit prototype edit of existing source"}`);
  try {
    const result = await provider.generate({ ...request, signal: AbortSignal.timeout(900_000),
      onProgress(progress) { const snapshot = structuredClone(progress); progressEvidence = progressEvidence.then(async () => { await json(join(directory, "progress.json"), snapshot); if (snapshot.pagePreview) await json(join(directory, `published-${snapshot.pagePreview.pageId}.json`), snapshot.pagePreview.document); }); void progressEvidence.catch(() => undefined); },
      onInteraction: async interaction => { if (interaction.kind === "permission") return { kind: "permission", approved: true }; throw new Error(`Unexpected clarification: ${interaction.question}`); },
    });
    await progressEvidence; await json(join(directory, "generation-result.json"), result); assert.equal(result.document.kind, "html");
    const document = result.document as HtmlPrototypeDocument; await json(join(directory, "document.json"), document);
    const files = [];
    for (const file of document.files) { const path = resolve(directory, "source", file.path); assert.ok(path.startsWith(resolve(directory, "source") + sep)); await mkdir(dirname(path), { recursive: true }); await writeFile(path, file.content); files.push({ path: file.path, sha256: hash(file.content) }); }
    await json(join(directory, "source-files.json"), files); await writeFile(join(directory, "app.html"), renderHtmlPrototypeHtml(document));
    return result;
  } finally { await progressEvidence.catch(() => undefined); await json(join(directory, "tool-events.json"), events); }
}
async function verifyPages(result: PrototypeGenerationResult, mode: "design" | "prototype", browser: Browser, inspector: HttpHtmlAppInspector) {
  assert.equal(result.document.kind, "html"); const document = result.document as HtmlPrototypeDocument, directory = join(output, mode);
  assert.equal(document.purpose, mode); assert.equal(result.designBrief?.purpose, mode);
  assert.deepEqual(document.files.filter(file => /\.html?$/iu.test(file.path)).map(file => file.path).sort(), [...entrypoints].sort());
  if (mode === "design") {
    const plan = parseHtmlAppPagePlan({ pages: result.pagePlan }); assert.equal(plan.length, 3);
    assert.deepEqual(plan.map(page => page.entrypoint).sort(), [...entrypoints].sort());
    assert.ok(plan.every(page => page.contentBrief.requiredContent.some(item => /Design Systems|Lin Chen|Full name|Email|24 September|14:00/iu.test(item))), "Each real page plan must carry concrete content");
  }
  const modelCoverage = JSON.parse(await readFile(join(directory, "model-inspection-coverage.json"), "utf8")) as Array<{ entrypoint: string; width: number; accepted: boolean; probes?: unknown[] }>;
  const checks = [];
  for (const entrypoint of entrypoints) for (const width of [1280, 390]) {
    assert.ok(modelCoverage.some(item => item.accepted && item.entrypoint === entrypoint && item.width === width), `Model must inspect ${entrypoint} at ${width}`);
    const viewport = { width, height: width === 390 ? 844 : 800 }, html = renderHtmlPrototypeHtml({ ...document, entrypoint });
    const prefix = `final-${entrypoint.replace(".html", "")}-${width}`;
    const inspection = await inspector.inspect({ inspectionId: `purpose-${mode}-${prefix}`, html, htmlContentHash: hash(html), viewport });
    await saveInspection(directory, `${prefix}-inspection`, inspection);
    const page = await browser.newPage({ viewport, reducedMotion: "reduce" }); const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    try {
      await page.setContent(html); await settled(page, entrypoint); const app = page.frameLocator("#canvas-html-app"), body = (await app.locator("body").innerText()).replace(/\s+/gu, " ");
      assert.match(body, /Design Systems/iu); assert.match(body, /24\s+(September|Sep)/iu); assert.match(body, /14:00/iu); assert.match(body, /Asia\/Shanghai/iu); assert.match(body, /90/iu); assert.match(body, /free/iu); assert.match(body, /24\s+(places|seats)/iu);
      if (entrypoint === "index.html") for (const text of ["Audit an interface", "Define reusable foundations", "Build a component checklist"]) assert.ok(body.includes(text), `Missing overview outcome: ${text}`);
      if (entrypoint === "session.html") { assert.match(body, /Lin Chen/); for (const text of ["Interface audit", "Foundations and tokens", "Component checklist", "15:30", "screenshot"]) assert.ok(body.includes(text), `Missing session content: ${text}`); }
      if (entrypoint === "register.html") { assert.equal(await app.getByLabel("Full name", { exact: true }).count(), 1); assert.equal(await app.getByLabel("Email", { exact: true }).count(), 1); assert.match(body, /Live workshop/); assert.match(body, /Recording only/); }
      const overflow = await app.locator("html").evaluate(element => element.scrollWidth - element.clientWidth); assert.ok(overflow <= 2, `${entrypoint} ${width}px overflows ${overflow}px`);
      await page.screenshot({ path: join(directory, `${prefix}.png`), animations: "disabled" });
      // An element screenshot cannot paint content beyond an opaque iframe's viewport.
      const maximumScroll = await app.locator("html").evaluate(element => Math.max(0, element.scrollHeight - element.clientHeight));
      for (let offset = viewport.height - 96, part = 1; maximumScroll > 0; offset += viewport.height - 96, part++) {
        const top = Math.min(offset, maximumScroll);
        await app.locator("body").evaluate(async (_element, top) => { window.scrollTo({ top, behavior: "instant" }); await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); }, top);
        await page.screenshot({ path: join(directory, `${prefix}-scroll-${part}.png`), animations: "disabled" });
        if (top === maximumScroll) break;
      }
      assert.deepEqual(errors, []); assert.equal(await page.locator("#canvas-html-app").getAttribute("data-canvas-html-error"), null); assert.equal(inspection.findings.filter(item => item.severity === "error").length, 0);
      checks.push({ entrypoint, width, status: "passed", overflow, bodyText: body }); console.log(`PAGE PASS ${mode} ${entrypoint} ${width}px`);
    } catch (error) { checks.push({ entrypoint, width, status: "failed", error: String(error) }); console.log(`PAGE FAIL ${mode} ${entrypoint} ${width}px ${String(error)}`); }
    finally { await page.close(); await json(join(directory, "page-verification.json"), checks); }
  }
  return { checks, modelCoverage };
}
async function verifyPrototype(document: HtmlPrototypeDocument, browser: Browser) {
  const directory = join(output, "prototype"), checks = [];
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 800 }, reducedMotion: "reduce" }); page.setDefaultTimeout(10_000);
    try {
      await page.setContent(renderHtmlPrototypeHtml(document)); await settled(page, "index.html");
      const app = page.frameLocator("#canvas-html-app");
      await app.getByRole("link", { name: "View session details" }).click(); await settled(page, "session.html");
      await app.getByRole("link", { name: "Reserve a place" }).first().click(); await settled(page, "register.html");
      await app.getByRole("button", { name: "Submit registration" }).click(); await app.getByRole("alert").filter({ hasText: /\S/ }).waitFor();
      assert.equal(await app.getByRole("status").isVisible(), false, "Empty submission must not confirm");
      await page.screenshot({ path: join(directory, `flow-invalid-${width}.png`), animations: "disabled" });
      await app.getByLabel("Full name", { exact: true }).fill("Alex Chen"); await app.getByLabel("Email", { exact: true }).fill("not-an-email");
      await app.getByRole("button", { name: "Submit registration" }).click(); await app.getByRole("alert").filter({ hasText: /\S/ }).waitFor();
      const emailField = app.getByLabel("Email", { exact: true });
      const descriptionIds = (await emailField.getAttribute("aria-describedby") ?? "").split(/\s+/u).filter(Boolean);
      const hasVisibleDescription = (await Promise.all(descriptionIds.map(async id => {
        const description = app.locator(`#${id}`);
        return await description.isVisible() && (await description.innerText()).trim().length > 0;
      }))).some(Boolean);
      assert.ok(await emailField.getAttribute("aria-invalid") === "true" || hasVisibleDescription, "Invalid email must identify the affected field or provide visible associated feedback");
      assert.equal(await app.getByRole("status").isVisible(), false, "Invalid email must not confirm");
      await app.getByLabel("Email", { exact: true }).fill("alex@example.invalid");
      const select = app.getByRole("combobox");
      if (await select.count()) await select.selectOption({ label: "Live workshop" }); else await app.getByRole("radio", { name: "Live workshop", exact: true }).check();
      await app.getByRole("button", { name: "Submit registration" }).click();
      const status = app.getByRole("status"); await status.filter({ hasText: "Alex Chen" }).waitFor();
      for (const text of ["alex@example.invalid", "Live workshop", "Design Systems", "24 September 2026"]) assert.ok((await status.innerText()).includes(text), `Confirmation missing ${text}`);
      await page.screenshot({ path: join(directory, `flow-confirmation-${width}.png`), animations: "disabled" });
      await app.getByRole("button", { name: "Edit registration" }).click(); assert.equal(await app.getByLabel("Full name", { exact: true }).inputValue(), "Alex Chen"); assert.equal(await app.getByLabel("Email", { exact: true }).inputValue(), "alex@example.invalid");
      if (await select.count()) await select.selectOption({ label: "Recording only" }); else await app.getByRole("radio", { name: "Recording only", exact: true }).check();
      await app.getByRole("button", { name: "Submit registration" }).click(); await status.filter({ hasText: "Recording" }).waitFor();
      const updatedConfirmation = (await status.innerText()).replace(/\s+/gu, " ");
      assert.ok(!updatedConfirmation.includes("Live workshop"));
      for (const text of ["Alex Chen", "alex@example.invalid", "Design Systems", "24 September 2026"]) assert.ok(updatedConfirmation.includes(text), `Updated confirmation missing ${text}`);
      await page.screenshot({ path: join(directory, `flow-reconfirmed-${width}.png`), animations: "disabled" });
      await app.getByRole("link", { name: /Session details$/u }).first().click(); await settled(page, "session.html");
      await app.getByRole("link", { name: /Workshop overview$/u }).first().click(); await settled(page, "index.html");
      assert.equal(await page.locator("#canvas-html-app").getAttribute("data-canvas-html-error"), null);
      checks.push({ width, status: "passed", checks: ["overview to session to registration", "empty and invalid email validation", "correct confirmation", "edit preserves populated fields", "changed format updates summary", "return navigation"] }); console.log(`FLOW PASS prototype ${width}px`);
    } catch (error) { await page.screenshot({ path: join(directory, `flow-failure-${width}.png`), animations: "disabled" }).catch(() => undefined); checks.push({ width, status: "failed", error: String(error) }); console.log(`FLOW FAIL prototype ${width}px ${String(error)}`); }
    finally { await page.close(); await json(join(directory, "flow-verification.json"), checks); }
  }
  return checks;
}
async function main() {
  await mkdir(output, { recursive: true }); const summary: Record<string, unknown> = { model, rendererUrl, inference: "real GitHub Copilot", startedAt: new Date().toISOString(), status: "running" };
  const previous = verifyExisting ? JSON.parse(await readFile(join(output, "summary.json"), "utf8")) as Record<string, unknown> : undefined;
  if (previous) { await mkdir(join(output, "verification-attempts"), { recursive: true }); await json(join(output, "verification-attempts", `${new Date().toISOString().replace(/[:.]/gu, "-")}.json`), previous); summary.verificationMode = "unchanged saved sources; no model call"; }
  const save = () => json(join(output, "summary.json"), summary); await save();
  const token = verifyExisting ? "" : process.env.CANVAS_COPILOT_TEST_TOKEN?.trim() || execFileSync("gh", ["auth", "token", "--hostname", "github.com"], { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }).trim();
  const inspector = new HttpHtmlAppInspector({ baseUrl: rendererUrl, tokenFile: join(root, "output/html-app-quality/runtime/inspector-token"), timeoutMs: 90_000 });
  const { chromium } = createRequire(join(root, "apps/browser-runner/package.json"))("playwright") as typeof import("../apps/browser-runner/node_modules/playwright/index.js"); const browser = await chromium.launch({ headless: true });
  try {
    const design = reuseDesign || verifyExisting ? JSON.parse(await readFile(join(output, "design/generation-result.json"), "utf8")) as PrototypeGenerationResult : await generate("design", token, inspector);
    if (previous) assert.equal(hash(JSON.stringify(design.document)), previous.designSourceSha256, "Reverification must retain the original real-model design source");
    summary.designSourceSha256 = hash(JSON.stringify(design.document)); summary.design = await verifyPages(design, "design", browser, inspector); await save();
    const prototype = verifyExisting ? JSON.parse(await readFile(join(output, "prototype/generation-result.json"), "utf8")) as PrototypeGenerationResult : await generate("prototype", token, inspector, design.document as HtmlPrototypeDocument);
    if (previous) assert.equal(hash(JSON.stringify(prototype.document)), previous.prototypeSourceSha256, "Reverification must retain the original real-model prototype source");
    const before = design.document as HtmlPrototypeDocument, after = prototype.document as HtmlPrototypeDocument;
    assert.equal(after.prototypeId, before.prototypeId); assert.equal(after.createdAt, before.createdAt); assert.equal(after.entrypoint, before.entrypoint);
    for (const file of before.files) { const edited = after.files.find(item => item.path === file.path); assert.ok(edited, `Original source path removed: ${file.path}`); if (/\.(svg|png|jpe?g|webp|gif|avif|woff2?|ttf|otf)$/iu.test(file.path)) assert.equal(edited.content, file.content, `Original asset modified: ${file.path}`); }
    summary.prototypeSourceSha256 = hash(JSON.stringify(after)); summary.identityAndAssetsPreserved = true; summary.prototype = await verifyPages(prototype, "prototype", browser, inspector); summary.flows = await verifyPrototype(after, browser);
    const statuses = [summary.design, summary.prototype].flatMap(value => (value as { checks: Array<{ status: string }> }).checks).concat(summary.flows as Array<{ status: string }>);
    summary.status = statuses.every(item => item.status === "passed") ? "passed" : "failed";
  } catch (error) { summary.status = "failed"; summary.error = String(error); console.error(String(error)); }
  finally { await browser.close(); summary.finishedAt = new Date().toISOString(); await save(); }
  if (summary.status !== "passed") process.exitCode = 1;
}
main().catch(error => { console.error(String(error)); process.exitCode = 1; });

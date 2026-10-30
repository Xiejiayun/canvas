import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Page, Browser, Frame } from "../apps/browser-runner/node_modules/playwright/index.js";
import { createUiReferencePrototype, evaluateUiPrototype, renderUiPrototypeHtml, type PrototypeArtifactRevisionRecord, type UiPrototypeDocument } from "../packages/prototype-artifacts/src/index.js";
import { buildUiDeliverable, buildUiRenderDocument } from "../packages/product-runtime/src/ui-deliverable.js";
import { PlaywrightUiRenderer } from "../apps/browser-runner/src/ui-renderer.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT = path.resolve(ROOT, "output/web-mobile-prototypes");
const RUN_ID = new Date().toISOString().replaceAll(/[^\dTZ]/g, "");
const browserRequire = createRequire(path.join(ROOT, "apps/browser-runner/package.json"));
const { chromium } = browserRequire("playwright") as typeof import("../apps/browser-runner/node_modules/playwright/index.js");
const SOURCE_FILES = [
  "pnpm-lock.yaml", "apps/browser-runner/package.json", "packages/prototype-artifacts/src/index.ts",
  "scripts/verify_web_mobile_prototypes.ts", "packages/prototype-artifacts/src/contracts.ts", "packages/prototype-artifacts/src/validation.ts",
  "packages/prototype-artifacts/src/ui-presentation.ts", "packages/prototype-artifacts/src/ui-reference-prototypes.ts", "packages/prototype-artifacts/src/ui-quality.ts",
  "packages/prototype-artifacts/src/ui-renderer.ts", "packages/prototype-artifacts/src/ui-renderer-css.ts", "packages/prototype-artifacts/src/ui-renderer-runtime.ts",
  "packages/product-runtime/src/ui-deliverable.ts", "packages/product-runtime/src/ui-deliverable-lock.ts", "packages/product-runtime/src/deterministic-zip.ts",
  "apps/browser-runner/src/ui-renderer.ts",
];
const VIEWPORTS = [{ width: 320, height: 900 }, { width: 390, height: 844 }, { width: 1440, height: 900 }, { width: 1920, height: 1080 }];
const FIXTURE_TIME = "2026-09-13T00:00:00.000Z";
const digest = (bytes: string | Buffer): string => createHash("sha256").update(bytes).digest("hex");
const relative = (filename: string): string => path.relative(ROOT, filename).replaceAll("\\", "/");
const commandOutputs: { command: string; cwd: string; exitCode: number | null; log: string }[] = [];
const assertions: { name: string; passed: boolean; details?: unknown }[] = [];
const screenshots: { path: string; sha256: string; artifactId: string; surface: string; pageId: string; state: string; viewport: { width: number; height: number }; textScale: number; measures: unknown }[] = [];
const artifactRecords: unknown[] = [];
const failures: { name: string; message: string }[] = [];
const servers: Server[] = [];

async function sourceSnapshot(): Promise<{ aggregate: string; files: Record<string, string> }> {
  const files: Record<string, string> = {};
  for (const filename of SOURCE_FILES) files[filename] = digest(await readFile(path.join(ROOT, filename)));
  return { aggregate: digest(JSON.stringify(files)), files };
}

async function checked(name: string, task: () => Promise<unknown>): Promise<void> {
  try { const details = await task(); assertions.push({ name, passed: true, ...(details === undefined ? {} : { details }) }); console.log(`PASS ${name}`); }
  catch (error) { const message = error instanceof Error ? error.stack ?? error.message : String(error); assertions.push({ name, passed: false, details: message }); failures.push({ name, message }); console.error(`FAIL ${name}: ${message}`); }
}

async function serve(directory: string): Promise<string> {
  const server = createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
      const candidate = path.resolve(directory, `.${pathname === "/" ? "/index.html" : pathname}`);
      if (!candidate.startsWith(`${directory}${path.sep}`)) { response.writeHead(403).end(); return; }
      const extension = path.extname(candidate);
      const media = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" }[extension] ?? "application/octet-stream";
      response.writeHead(200, { "content-type": media, "cache-control": "no-store" }); response.end(await readFile(candidate));
    } catch { response.writeHead(404).end(); }
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

async function capture(page: Page, document: UiPrototypeDocument, surface: string, name: string, textScale = 1): Promise<void> {
  const viewport = page.viewportSize()!;
  const measures = await page.evaluate(() => {
    const shown = (item: Element): boolean => { const rect = item.getBoundingClientRect(); return rect.width > 0 && rect.height > 0 && getComputedStyle(item).visibility !== "hidden"; };
    const outside = [...window.document.querySelectorAll<HTMLElement>(".deliverable-node, .deliverable-control")].filter(shown).filter((item) => { const rect = item.getBoundingClientRect(); return rect.left < -1 || rect.right > innerWidth + 1; }).map((item) => ({ id: item.dataset["nodeId"] ?? item.id, left: item.getBoundingClientRect().left, right: item.getBoundingClientRect().right }));
    const controls = [...window.document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>("button,input,select")].filter(shown).map((item) => {
      const rect = item.getBoundingClientRect();
      const name = item.getAttribute("aria-label") || (item instanceof HTMLButtonElement ? item.textContent : [...item.labels ?? []].map((label) => label.textContent).join(" ")) || "";
      const clickable = item instanceof HTMLInputElement && item.type === "checkbox" && item.closest("label") ? item.closest("label")!.getBoundingClientRect() : rect;
      return { id: item.id || item.dataset["nodeId"] || name, name: name.trim(), width: rect.width, height: rect.height, targetWidth: clickable.width, targetHeight: clickable.height, disabled: item.disabled, labels: item instanceof HTMLButtonElement ? undefined : item.labels?.length ?? 0 };
    });
    const page = window.document.querySelector<HTMLElement>("#prototype-page")!;
    return { width: innerWidth, scrollWidth: window.document.documentElement.scrollWidth, outside, controls, pageId: page.dataset["pageId"]!, pageState: page.dataset["pageState"]!, pending: page.getAttribute("aria-busy") === "true", feedbackStatus: page.querySelector<HTMLElement>(".deliverable-feedback")?.dataset["status"], transform: getComputedStyle(page).transform, rootFontSize: getComputedStyle(window.document.documentElement).fontSize };
  });
  const filename = path.join(OUTPUT, "screenshots", `${document.prototypeId}-${surface}-${name}-${viewport.width}x${viewport.height}${textScale === 1 ? "" : "-text200"}.png`);
  await mkdir(path.dirname(filename), { recursive: true });
  const png = await page.screenshot({ path: filename, fullPage: true, animations: "disabled" });
  screenshots.push({ path: relative(filename), sha256: `sha256:${digest(png)}`, artifactId: document.prototypeId, surface, pageId: measures.pageId, state: measures.pageState, viewport, textScale, measures });
  assert.ok(measures.scrollWidth <= measures.width + 1, `Document overflow at ${viewport.width}: ${measures.scrollWidth}`);
  assert.deepEqual(measures.outside, [], `Nodes outside ${viewport.width} CSS px`);
  assert.equal(measures.transform, "none", "Responsive content must reflow without scale transforms");
  assert.deepEqual(measures.controls.filter((control) => !control.name), [], "Controls need accessible names");
  assert.deepEqual(measures.controls.filter((control) => control.labels !== undefined && control.labels === 0), [], "Fields need visible associated labels");
  assert.deepEqual(measures.controls.filter((control) => !control.disabled && (control.targetWidth < 43.5 || control.targetHeight < 43.5)), [], "Project browser controls need 44 CSS px touch targets");
}

async function active(page: Page, id: string): Promise<void> { await page.locator(`#prototype-page[data-page-id="${id}"]`).waitFor(); }
async function screen(page: Page, id: string): Promise<void> { await page.getByRole("combobox", { name: "Review screen", exact: true }).selectOption(id); await active(page, id); }
async function assertValue(page: Page, label: string, value: string): Promise<void> { assert.equal(await page.getByLabel(label, { exact: true }).inputValue(), value); }

/** Locate inside the sandbox while keyboard input and screenshots belong to its host page. */
function sandboxSurface(frame: Frame, page: Page): Page {
  return new Proxy(frame, { get(target, property) {
    if (property === "keyboard") return page.keyboard;
    if (property === "clock") return page.clock;
    if (property === "viewportSize") return page.viewportSize.bind(page);
    if (property === "screenshot") return page.screenshot.bind(page);
    const value = Reflect.get(target, property);
    return typeof value === "function" ? value.bind(target) : value;
  } }) as unknown as Page;
}

async function focusCheck(page: Page): Promise<unknown> {
  await page.locator("#prototype-page").focus();
  await page.keyboard.press("Tab");
  const focus = await page.evaluate(() => {
    const item = window.document.activeElement as HTMLElement;
    const style = getComputedStyle(item);
    const bounds = item.getBoundingClientRect();
    return { tag: item.tagName, name: item.textContent ?? item.getAttribute("aria-label"), focusVisible: item.matches(":focus-visible"), outlineWidth: style.outlineWidth, outlineStyle: style.outlineStyle, left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom, viewportHeight: innerHeight };
  });
  assert.ok(["BUTTON", "INPUT", "SELECT", "A"].includes(focus.tag));
  assert.equal(focus.focusVisible, true);
  assert.ok(parseFloat(focus.outlineWidth) > 0 && focus.outlineStyle !== "none", "Keyboard focus needs a visible outline");
  assert.ok(focus.bottom > 0 && focus.top < focus.viewportHeight, "Focused control must be visible");
  return focus;
}

async function contrastCheck(page: Page): Promise<unknown> {
  const report = await page.evaluate(() => {
    type Rgba = [number, number, number, number];
    const color = (value: string): Rgba => { const values = value.match(/[\d.]+/g)?.map(Number) ?? []; return [values[0] ?? 0, values[1] ?? 0, values[2] ?? 0, values[3] ?? 1]; };
    const over = (top: Rgba, bottom: Rgba): Rgba => [top[0] * top[3] + bottom[0] * (1 - top[3]), top[1] * top[3] + bottom[1] * (1 - top[3]), top[2] * top[3] + bottom[2] * (1 - top[3]), 1];
    const background = (item: Element | null): Rgba => item === null ? [255, 255, 255, 1] : over(color(getComputedStyle(item).backgroundColor), background(item.parentElement));
    const luminance = (rgba: Rgba): number => rgba.slice(0, 3).map((n) => { const s = n / 255; return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4; }).reduce((sum, n, index) => sum + n * [.2126, .7152, .0722][index]!, 0);
    const ratio = (a: Rgba, b: Rgba): number => (Math.max(luminance(a), luminance(b)) + .05) / (Math.min(luminance(a), luminance(b)) + .05);
    const values = [...window.document.querySelectorAll<HTMLElement>(".deliverable-node.text,.deliverable-node.button,.deliverable-control,.deliverable-node.input>label,.deliverable-help,.deliverable-error")].filter((item) => item.getBoundingClientRect().width > 0 && item.getBoundingClientRect().height > 0 && !item.closest("[hidden]")).map((item) => {
      const style = getComputedStyle(item); const bg = background(item); const fg = over(color(style.color), bg);
      const minimum = parseFloat(style.fontSize) >= 24 || (parseFloat(style.fontSize) >= 18.6667 && parseInt(style.fontWeight) >= 700) ? 3 : 4.5;
      const boundary = item.matches(".deliverable-control") ? ratio(color(style.borderColor), background(item.parentElement)) : undefined;
      return { id: item.dataset["nodeId"] || item.id || item.textContent?.slice(0, 80), ratio: ratio(fg, bg), minimum, ...(boundary === undefined ? {} : { boundaryRatio: boundary }) };
    });
    return { checked: values.length, violations: values.filter((item) => item.ratio + .01 < item.minimum || (item.boundaryRatio !== undefined && item.boundaryRatio + .01 < 3)), lowestTextRatio: Math.min(...values.map((item) => item.ratio)) };
  });
  assert.deepEqual(report.violations, [], "Computed text and necessary control boundaries must meet applicable contrast rules");
  return report;
}

async function bookingFlow(page: Page, document: UiPrototypeDocument, surface: string): Promise<void> {
  const id = (key: string): string => `${document.prototypeId}:${key}`;
  await page.getByRole("button", { name: "Explore Rest & reset", exact: true }).focus(); await page.keyboard.press("Enter"); await active(page, id("detail"));
  await page.getByRole("button", { name: "Choose date & time", exact: true }).click(); await active(page, id("schedule"));
  await page.getByRole("button", { name: "Continue to contact details", exact: true }).click(); await active(page, id("contact"));
  await page.getByLabel("Full name (required)", { exact: true }).fill("Taylor Rivers");
  await page.getByLabel("Email address (required)", { exact: true }).fill("invalid-email");
  await page.getByRole("button", { name: "Confirm booking", exact: true }).click(); await active(page, id("schedule"));
  assert.equal(await page.getByLabel("Visit date (required)", { exact: true }).getAttribute("aria-invalid"), "true");
  assert.equal(await page.evaluate(() => (window.document.activeElement as HTMLInputElement).name), "bookingDate");
  await page.getByLabel("Visit date (required)", { exact: true }).fill("2026-10-08");
  await page.getByLabel("Preferred time (required)", { exact: true }).selectOption("14:30");
  await page.getByRole("button", { name: "Continue to contact details", exact: true }).click();
  await assertValue(page, "Full name (required)", "Taylor Rivers"); await assertValue(page, "Email address (required)", "invalid-email");
  await page.getByRole("button", { name: "Confirm booking", exact: true }).click();
  assert.equal(await page.getByLabel("Email address (required)", { exact: true }).getAttribute("aria-invalid"), "true");
  await capture(page, document, surface, "invalid-email");
  await page.getByLabel("Email address (required)", { exact: true }).fill("taylor@example.test");
  await page.getByLabel("Access needs or a note (optional)", { exact: true }).fill("Please use the step-free entrance.");
  await page.getByRole("button", { name: "Back to date & time", exact: true }).click(); await active(page, id("schedule"));
  await assertValue(page, "Visit date (required)", "2026-10-08"); await assertValue(page, "Preferred time (required)", "14:30");
  await page.getByRole("button", { name: "Check Saturday availability", exact: true }).click(); await active(page, id("unavailable"));
  await page.getByRole("button", { name: "Choose another day", exact: true }).click(); await assertValue(page, "Visit date (required)", "2026-10-08");
  await page.getByRole("button", { name: "Continue to contact details", exact: true }).click();
  await page.getByRole("checkbox", { name: "Fail next submission", exact: true }).check();
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000));
  await page.getByRole("button", { name: "Confirm booking", exact: true }).click();
  assert.equal(await page.locator("#prototype-page").getAttribute("aria-busy"), "true");
  assert.equal(await page.getByRole("button", { name: "Confirm booking", exact: true }).isDisabled(), true);
  await capture(page, document, surface, "submission-pending");
  await page.clock.runFor(500); await page.clock.resume();
  await page.getByText("Simulated submission failed.", { exact: false }).waitFor();
  await capture(page, document, surface, "submission-failed");
  await assertValue(page, "Full name (required)", "Taylor Rivers"); await assertValue(page, "Email address (required)", "taylor@example.test");
  await page.getByRole("button", { name: "Confirm booking", exact: true }).focus(); await page.keyboard.press("Enter"); await active(page, id("success"));
  await capture(page, document, surface, "submitted-success");
  await page.getByRole("button", { name: "Review booking details", exact: true }).click(); await assertValue(page, "Email address (required)", "taylor@example.test");
  await page.getByRole("button", { name: "Reset prototype", exact: true }).click(); await active(page, id("discover"));
}

async function workFlow(page: Page, document: UiPrototypeDocument, surface: string): Promise<void> {
  const id = (key: string): string => `${document.prototypeId}:${key}`;
  const cards = page.locator('[data-node-id$="-search"]:visible');
  await page.getByLabel("Search work items", { exact: true }).fill("keyboard"); assert.equal(await cards.count(), 1);
  await page.getByLabel("Status", { exact: true }).selectOption("blocked"); assert.equal(await cards.count(), 0);
  await capture(page, document, surface, "search-empty");
  await page.getByRole("button", { name: "Clear filters", exact: true }).click(); assert.equal(await cards.count(), 3);
  await assertValue(page, "Search work items", ""); await assertValue(page, "Status", "all");
  await page.getByLabel("Search work items", { exact: true }).fill("MAYA"); await page.getByLabel("Status", { exact: true }).selectOption("review"); assert.equal(await cards.count(), 1);
  await page.getByRole("button", { name: "Review launch checklist", exact: true }).click(); await active(page, id("detail"));
  await page.getByRole("button", { name: "Back to work queue", exact: true }).click(); await assertValue(page, "Search work items", "MAYA"); await assertValue(page, "Status", "review");
  await page.getByRole("button", { name: "Review launch checklist", exact: true }).click();
  await page.getByRole("button", { name: "Save review", exact: true }).click(); assert.equal(await page.getByLabel("Review decision (required)", { exact: true }).getAttribute("aria-invalid"), "true");
  await page.getByLabel("Review decision (required)", { exact: true }).selectOption("follow-up"); await page.getByLabel("Decision note (required)", { exact: true }).fill("Confirm support ownership before shipping.");
  await page.getByRole("checkbox", { name: "Fail next submission", exact: true }).check();
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000));
  await page.getByLabel("Decision note (required)", { exact: true }).press("Enter"); assert.equal(await page.locator("#prototype-page").getAttribute("aria-busy"), "true");
  await capture(page, document, surface, "submission-pending");
  await page.clock.runFor(500); await page.clock.resume();
  await page.getByText("Simulated submission failed.", { exact: false }).waitFor(); await capture(page, document, surface, "submission-failed");
  await assertValue(page, "Decision note (required)", "Confirm support ownership before shipping.");
  await page.getByRole("button", { name: "Save review", exact: true }).click(); await active(page, id("result")); await capture(page, document, surface, "submitted-success");
  await page.getByRole("button", { name: "Return to work queue", exact: true }).click(); await assertValue(page, "Search work items", "MAYA"); await assertValue(page, "Status", "review");
  await screen(page, id("loading")); assert.equal(await page.locator("#prototype-page").getAttribute("data-page-state"), "loading"); await page.getByRole("button", { name: "Return to saved queue", exact: true }).click(); await assertValue(page, "Search work items", "MAYA");
  await screen(page, id("error")); await page.getByRole("button", { name: "Try again", exact: true }).click(); await assertValue(page, "Status", "review");
  await screen(page, id("empty")); await page.getByRole("button", { name: "Clear filters and show queue", exact: true }).click(); await assertValue(page, "Search work items", ""); await assertValue(page, "Status", "all");
}

async function independentWorkItems(page: Page, artifact: UiPrototypeDocument, surface: string): Promise<void> {
  const id = (key: string): string => `${artifact.prototypeId}:${key}`;
  await page.getByRole("button", { name: "Reset prototype", exact: true }).click();
  await page.getByRole("button", { name: "Review launch checklist", exact: true }).click();
  await page.getByLabel("Review decision (required)", { exact: true }).selectOption("ready"); await page.getByLabel("Decision note (required)", { exact: true }).fill("Launch acceptance only.");
  await page.getByRole("button", { name: "Save review", exact: true }).click(); await active(page, id("result")); await page.getByRole("button", { name: "Return to work queue", exact: true }).click();

  await page.getByLabel("Search work items", { exact: true }).fill("Owen"); await page.getByLabel("Status", { exact: true }).selectOption("review");
  await page.getByRole("button", { name: "Review accessibility checks", exact: true }).click(); await active(page, id("accessibility-detail"));
  await page.getByRole("heading", { name: "Review accessibility checks", exact: true }).waitFor();
  await assertValue(page, "Accessibility decision (required)", ""); await assertValue(page, "Accessibility review note (required)", ""); assert.equal(await page.getByLabel("Decision note (required)", { exact: true }).count(), 0);
  await page.getByRole("button", { name: "Save accessibility review", exact: true }).click(); assert.equal(await page.getByLabel("Accessibility decision (required)", { exact: true }).getAttribute("aria-invalid"), "true");
  await page.getByLabel("Accessibility decision (required)", { exact: true }).selectOption("accepted"); await page.getByLabel("Accessibility review note (required)", { exact: true }).fill("Accessibility acceptance: keyboard and labels checked.");
  await capture(page, artifact, surface, "accessibility-form-filled"); await page.getByRole("button", { name: "Save accessibility review", exact: true }).click(); await active(page, id("accessibility-result"));
  await page.getByRole("heading", { name: "Accessibility review recorded.", exact: true }).waitFor(); await page.getByText("Decision: Accept these findings", { exact: true }).waitFor(); await capture(page, artifact, surface, "accessibility-submitted");
  await page.getByRole("button", { name: "Review accessibility decision", exact: true }).click(); await assertValue(page, "Accessibility review note (required)", "Accessibility acceptance: keyboard and labels checked.");
  await page.getByRole("button", { name: "Back to work queue", exact: true }).click(); await active(page, id("queue"));
  await assertValue(page, "Search work items", "Owen"); await assertValue(page, "Status", "review"); await page.getByRole("button", { name: "Clear filters", exact: true }).click();

  await page.getByLabel("Search work items", { exact: true }).fill("Ari"); await page.getByLabel("Status", { exact: true }).selectOption("blocked");
  await page.getByRole("button", { name: "Resolve support handoff", exact: true }).click(); await active(page, id("handoff-detail")); await page.getByRole("heading", { name: "Resolve support handoff", exact: true }).waitFor();
  await assertValue(page, "Support owner (required)", ""); await assertValue(page, "Handoff note (required)", ""); assert.equal(await page.getByLabel("Accessibility review note (required)", { exact: true }).count(), 0);
  await page.getByRole("button", { name: "Confirm support handoff", exact: true }).click(); assert.equal(await page.getByLabel("Support owner (required)", { exact: true }).getAttribute("aria-invalid"), "true");
  await page.getByLabel("Support owner (required)", { exact: true }).selectOption("mina-chen"); await page.getByLabel("Handoff note (required)", { exact: true }).fill("Support acceptance: Mina covers 09:00; escalate to Ari.");
  await capture(page, artifact, surface, "handoff-form-filled"); await page.getByRole("button", { name: "Confirm support handoff", exact: true }).click(); await active(page, id("handoff-result"));
  await page.getByRole("heading", { name: "Support has an owner and a plan.", exact: true }).waitFor(); await page.getByText("Support owner: Mina Chen", { exact: true }).waitFor(); assert.equal(await page.getByText("Support owner: Ari Shah", { exact: true }).isVisible(), false); await capture(page, artifact, surface, "handoff-submitted");
  await page.getByRole("button", { name: "Review handoff plan", exact: true }).click(); await assertValue(page, "Support owner (required)", "mina-chen"); await assertValue(page, "Handoff note (required)", "Support acceptance: Mina covers 09:00; escalate to Ari.");
  await page.getByRole("button", { name: "Back to work queue", exact: true }).click();
  await assertValue(page, "Search work items", "Ari"); await assertValue(page, "Status", "blocked"); await page.getByRole("button", { name: "Clear filters", exact: true }).click();
  await page.getByRole("button", { name: "Review launch checklist", exact: true }).click(); await assertValue(page, "Review decision (required)", "ready"); await assertValue(page, "Decision note (required)", "Launch acceptance only.");
  await page.getByRole("button", { name: "Back to work queue", exact: true }).click(); await page.getByRole("button", { name: "Review accessibility checks", exact: true }).click(); await assertValue(page, "Accessibility review note (required)", "Accessibility acceptance: keyboard and labels checked.");
  await page.getByRole("button", { name: "Reset prototype", exact: true }).click();
}

async function extractStoredZip(bytes: Buffer, destination: string): Promise<void> {
  let offset = 0; let entries = 0;
  while (bytes.readUInt32LE(offset) === 0x04034b50) {
    assert.equal(bytes.readUInt16LE(offset + 8), 0, "The deterministic export uses stored ZIP entries");
    const size = bytes.readUInt32LE(offset + 18); const nameSize = bytes.readUInt16LE(offset + 26); const extraSize = bytes.readUInt16LE(offset + 28);
    const name = bytes.subarray(offset + 30, offset + 30 + nameSize).toString("utf8");
    const filename = path.resolve(destination, name);
    assert.ok(filename.startsWith(`${destination}${path.sep}`), "ZIP entry cannot leave extraction directory");
    const begin = offset + 30 + nameSize + extraSize;
    await mkdir(path.dirname(filename), { recursive: true }); await writeFile(filename, bytes.subarray(begin, begin + size));
    offset = begin + size; entries++;
  }
  assert.ok(entries >= 10); assert.equal(bytes.readUInt32LE(offset), 0x02014b50);
}

async function runCommand(command: string, args: string[], cwd: string, logName: string): Promise<void> {
  let output = "";
  const exitCode = await new Promise<number | null>((resolve, reject) => {
    const child = spawn(command, args, { cwd, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (data) => { output += data.toString(); }); child.stderr.on("data", (data) => { output += data.toString(); });
    child.on("error", reject); child.on("close", resolve);
  });
  const logfile = path.join(OUTPUT, "logs", logName); await mkdir(path.dirname(logfile), { recursive: true }); await writeFile(logfile, output);
  commandOutputs.push({ command: [command, ...args].join(" "), cwd: relative(cwd), exitCode, log: relative(logfile) });
  assert.equal(exitCode, 0, `${command} failed: ${output.slice(-3000)}`);
}

async function reactBuild(zip: Buffer, name: string): Promise<string> {
  const directory = path.join(OUTPUT, "react", name, RUN_ID); await mkdir(directory, { recursive: true }); await extractStoredZip(zip, directory);
  const command = process.platform === "win32" ? "cmd.exe" : "pnpm";
  const args = process.platform === "win32" ? ["/d", "/s", "/c", "pnpm --ignore-workspace install --offline --frozen-lockfile"] : ["--ignore-workspace", "install", "--offline", "--frozen-lockfile"];
  await runCommand(command, args, directory, `${name}-react-install.log`);
  const buildArgs = process.platform === "win32" ? ["/d", "/s", "/c", "pnpm build"] : ["build"];
  await runCommand(command, buildArgs, directory, `${name}-react-build.log`);
  return serve(path.join(directory, "dist"));
}

async function renderedExports(revision: PrototypeArtifactRevisionRecord, executablePath: string): Promise<unknown> {
  const document = buildUiRenderDocument(revision);
  const htmlBytes = Buffer.from(document.html);
  await writeFile(path.join(OUTPUT, "artifacts", `${revision.artifactId}-print.html`), htmlBytes);
  const renderer = new PlaywrightUiRenderer({ maximumConcurrentRenders: 1, executablePath });
  const records: unknown[] = [];
  try {
    for (const format of ["png", "pdf"] as const) {
      const output = await renderer.render({ schemaVersion: 1, renderId: `${revision.artifactId}-${format}`, format, htmlBase64: htmlBytes.toString("base64"), htmlBytes: htmlBytes.length, htmlSha256: document.htmlContentHash, pageCount: document.pageCount, viewportWidth: document.viewportWidth, maxOutputBytes: 50_000_000 });
      const bytes = Buffer.from(output.base64, "base64");
      assert.equal(bytes.length, output.bytes); assert.equal(`sha256:${digest(bytes)}`, output.sha256); assert.equal(output.pageCount, document.pageCount);
      if (format === "png") assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
      else {
        assert.equal(bytes.subarray(0, 4).toString(), "%PDF");
        const { PDFDocument } = browserRequire("pdf-lib") as typeof import("../apps/browser-runner/node_modules/pdf-lib");
        assert.equal((await PDFDocument.load(bytes)).getPageCount(), document.pageCount);
      }
      const filename = path.join(OUTPUT, "artifacts", `${revision.artifactId}.${format}`); await writeFile(filename, bytes);
      records.push({ path: relative(filename), format, sha256: output.sha256, pageCount: output.pageCount, widthPx: output.widthPx, heightPx: output.heightPx, bytes: output.bytes, rendererVersion: output.rendererVersion });
    }
    return records;
  } finally { await renderer.close(); }
}

async function printParity(page: Page, artifact: UiPrototypeDocument, origin: string, previewPath: string): Promise<unknown> {
  await page.setViewportSize({ width: artifact.defaultViewport.width + 64, height: 900 }); await page.goto(`${origin}/${previewPath}`);
  await active(page, artifact.pageOrder[0]!);
  const printPage = await page.context().newPage(); await printPage.setViewportSize({ width: artifact.defaultViewport.width + 64, height: 900 });
  try {
    await printPage.goto(`${origin}/artifacts/${artifact.prototypeId}-print.html`);
    const project = (target: Page, rootSelector: string) => target.evaluate((selector) => [...window.document.querySelector(selector)!.querySelectorAll<HTMLElement>(".deliverable-node.text,.deliverable-node.button,.deliverable-node.input")].map((node) => {
      const target = node.querySelector<HTMLElement>("input,select") ?? node; const style = getComputedStyle(target); const bounds = node.getBoundingClientRect();
      return { id: node.dataset["nodeId"], width: Math.round(bounds.width), height: Math.round(bounds.height), fontSize: style.fontSize, color: style.color, background: style.backgroundColor, radius: style.borderRadius, fontWeight: style.fontWeight };
    }).sort((a, b) => a.id!.localeCompare(b.id!)), rootSelector);
    let compared = 0;
    for (const pageId of artifact.pageOrder) {
      await screen(page, pageId);
      const live = await project(page, "#prototype-page"); const printed = await project(printPage, `[data-page-id="${pageId}"]`);
      assert.deepEqual(printed, live, `Print and live rendering disagree for ${pageId}`); compared += live.length;
    }
    return { pages: artifact.pageOrder.length, comparedLeafNodes: compared, properties: ["width", "height", "fontSize", "color", "background", "radius", "fontWeight"] };
  } catch (error) {
    await page.screenshot({ path: path.join(OUTPUT, "screenshots", `${artifact.prototypeId}-print-parity-failure.png`), fullPage: true });
    await writeFile(path.join(OUTPUT, `${artifact.prototypeId}-print-parity-failure.html`), await page.content());
    throw error;
  } finally { await printPage.close(); }
}

async function keyboardWorkFlow(page: Page, artifact: UiPrototypeDocument): Promise<void> {
  await page.getByRole("button", { name: "Reset prototype", exact: true }).click(); await page.locator("#prototype-page").focus();
  await page.keyboard.press("Tab"); assert.equal(await page.evaluate(() => (window.document.activeElement as HTMLInputElement).name), "search"); await page.keyboard.type("Maya");
  await page.keyboard.press("Tab"); await page.keyboard.press("ArrowDown"); await page.keyboard.press("Tab"); await page.keyboard.press("Enter"); await active(page, `${artifact.prototypeId}:detail`);
  await page.keyboard.press("Tab"); await page.keyboard.press("Tab"); assert.equal(await page.evaluate(() => (window.document.activeElement as HTMLInputElement).name), "reviewDecision");
  await page.keyboard.press("ArrowDown"); await page.keyboard.press("Tab"); await page.keyboard.type("Ready after the support handoff review."); await page.keyboard.press("Tab"); await page.keyboard.press("Enter"); await active(page, `${artifact.prototypeId}:result`);
}

async function mobileEnvironmentChecks(page: Page, artifact: UiPrototypeDocument): Promise<unknown> {
  const formPageId = `${artifact.prototypeId}:${artifact.prototypeId.startsWith("booking") ? "contact" : "detail"}`;
  const focusBounds: unknown[] = [];
  for (const viewport of [{ width: 390, height: 420 }, { width: 844, height: 390 }]) {
    await page.setViewportSize(viewport); await screen(page, formPageId); await page.locator("#prototype-page button[data-form-id]").focus();
    const focus = await page.evaluate(() => { const rect = window.document.activeElement!.getBoundingClientRect(); return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, width: innerWidth, height: innerHeight }; });
    assert.ok(focus.top >= 0 && focus.bottom <= focus.height && focus.left >= 0 && focus.right <= focus.width, "The form action must remain fully reachable in reduced keyboard space and landscape"); focusBounds.push(focus);
    await capture(page, artifact, "preview", viewport.width === 390 ? "keyboard-space" : "landscape");
  }
  const session = await page.context().newCDPSession(page);
  try {
    await page.setViewportSize({ width: 390, height: 844 }); await screen(page, artifact.pageOrder[0]!);
    await session.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 20, left: 48, bottom: 34, right: 32 } });
    const insets = await page.evaluate(() => { const toolbar = getComputedStyle(window.document.querySelector(".deliverable-toolbar")!); const stage = getComputedStyle(window.document.querySelector(".deliverable-stage")!); return { top: toolbar.paddingTop, left: stage.paddingLeft, right: stage.paddingRight, bottom: stage.paddingBottom }; });
    assert.deepEqual(insets, { top: "20px", left: "48px", right: "32px", bottom: "34px" }); await capture(page, artifact, "preview", "safe-area");
    return { focusBounds, safeAreaInsets: insets, keyboardMethod: "Reduced CSS viewport height; no native keyboard behavior claimed" };
  } finally { await session.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 0, left: 0, bottom: 0, right: 0 } }); await session.detach(); }
}

async function main(): Promise<void> {
  await mkdir(OUTPUT, { recursive: true });
  const startedAt = new Date().toISOString(); const source = await sourceSnapshot();
  const git = { head: execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim(), branch: execFileSync("git", ["branch", "--show-current"], { cwd: ROOT, encoding: "utf8" }).trim(), status: execFileSync("git", ["status", "--short"], { cwd: ROOT, encoding: "utf8" }).trim() };
  const candidates = [process.env["CHROMIUM_PATH"], chromium.executablePath(), "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].filter((value): value is string => typeof value === "string");
  const executablePath = candidates.find(existsSync); assert.ok(executablePath, "An installed Chromium browser is required; no network install is attempted");
  let browser: Browser | undefined;
  const browserErrors: string[] = []; const requests: string[] = [];
  try {
    browser = await chromium.launch({ headless: true, executablePath, args: ["--disable-background-networking"] });
    const origin = await serve(OUTPUT);
    for (const scenario of ["booking", "work-items"] as const) for (const preset of ["web", "mobile"] as const) {
      const name = `${scenario}-${preset}`; const document = createUiReferencePrototype({ scenario, preset, prototypeId: name, now: FIXTURE_TIME });
      const json = JSON.stringify(document); const contentHash = `sha256:${digest(json)}`;
      const revision: PrototypeArtifactRevisionRecord = { revisionId: `${name}-acceptance`, artifactId: name, projectId: "prototype-acceptance", revisionNumber: 1, status: "kept", document, contentHash, createdBy: "local-verifier", createdAt: FIXTURE_TIME };
      const deliverable = buildUiDeliverable(revision);
      await mkdir(path.join(OUTPUT, "artifacts"), { recursive: true });
      const previewPath = `artifacts/${name}-preview.html`; const htmlPath = `artifacts/${name}-export.html`;
      await writeFile(path.join(OUTPUT, previewPath), renderUiPrototypeHtml(document)); await writeFile(path.join(OUTPUT, htmlPath), deliverable.html.bytes); await writeFile(path.join(OUTPUT, "artifacts", `${name}.json`), `${JSON.stringify(document, null, 2)}\n`); await writeFile(path.join(OUTPUT, "artifacts", `${name}-react.zip`), deliverable.zip.bytes);
      artifactRecords.push({ artifactId: name, revisionId: revision.revisionId, sourceContentHash: contentHash, previewPath, htmlPath, htmlHash: deliverable.html.contentHash, zipHash: deliverable.zip.contentHash, builderVersion: deliverable.builderVersion, quality: evaluateUiPrototype(document) });
      const context = await browser.newContext({ viewport: preset === "mobile" ? VIEWPORTS[1]! : VIEWPORTS[2]!, reducedMotion: "reduce" });
      // tsx/esbuild preserves local function names inside serialized evaluate callbacks.
      await context.addInitScript({ content: "globalThis.__name = (functionValue) => functionValue;" });
      await context.route("**/*", async (route) => { if (new URL(route.request().url()).hostname === "127.0.0.1") await route.continue(); else { requests.push(route.request().url()); await route.abort(); } });
      const page = await context.newPage(); page.setDefaultTimeout(10_000); page.on("pageerror", (error) => browserErrors.push(`${name}: ${error.message}`));
      await page.clock.install();
      for (const surface of ["preview", "html-export"] as const) {
        await page.goto(`${origin}/${surface === "preview" ? previewPath : htmlPath}`); await active(page, document.pageOrder[0]!);
        await checked(`${name}/${surface}/keyboard-focus`, () => focusCheck(page));
        await checked(`${name}/${surface}/complete-task-and-recovery`, () => scenario === "booking" ? bookingFlow(page, document, surface) : workFlow(page, document, surface));
        if (scenario === "work-items") await checked(`${name}/${surface}/three-independent-work-items`, () => independentWorkItems(page, document, surface));
      }
      await checked(`${name}/sandbox-preview/complete-task-and-recovery`, async () => {
        const hostPath = `artifacts/${name}-sandbox-host.html`;
        await writeFile(path.join(OUTPUT, hostPath), `<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0"><iframe title="Sandbox prototype" sandbox="allow-scripts" src="/${previewPath}" style="display:block;border:0;width:100%;height:100vh"></iframe></body></html>`);
        await page.goto(`${origin}/${hostPath}`);
        const element = await page.locator("iframe").elementHandle(); const frame = await element!.contentFrame(); assert.ok(frame);
        const surface = sandboxSurface(frame, page); await active(surface, document.pageOrder[0]!);
        await (scenario === "booking" ? bookingFlow(surface, document, "sandbox-preview") : workFlow(surface, document, "sandbox-preview"));
        if (scenario === "work-items") await independentWorkItems(surface, document, "sandbox-preview");
      });
      await page.goto(`${origin}/${previewPath}`);
      for (const viewport of VIEWPORTS) {
        await page.setViewportSize(viewport);
        for (const pageId of document.pageOrder) {
          await screen(page, pageId);
          await checked(`${name}/render/${pageId}/${viewport.width}`, async () => { await capture(page, document, "preview", pageId.split(":").at(-1)!); return contrastCheck(page); });
        }
      }
      for (const viewport of [VIEWPORTS[0]!, VIEWPORTS[1]!, VIEWPORTS[2]!]) {
        await page.setViewportSize(viewport); await screen(page, document.pageOrder[0]!);
        await page.evaluate(() => { window.document.documentElement.style.fontSize = "200%"; });
        await checked(`${name}/text-resize200/${viewport.width}`, async () => { await capture(page, document, "preview", "entry", 2); return focusCheck(page); });
        await page.evaluate(() => { window.document.documentElement.style.fontSize = ""; });
      }
      if (scenario === "work-items") await checked(`${name}/keyboard-only-main-flow`, () => keyboardWorkFlow(page, document));
      if (preset === "mobile") await checked(`${name}/safe-area-landscape-keyboard-space`, () => mobileEnvironmentChecks(page, document));
      await checked(`${name}/react-export-offline-build-and-flow`, async () => {
        const reactOrigin = await reactBuild(deliverable.zip.bytes, name); await page.setViewportSize(preset === "mobile" ? VIEWPORTS[1]! : VIEWPORTS[2]!); await page.goto(reactOrigin); await active(page, document.pageOrder[0]!);
        await capture(page, document, "react-export", "entry"); await (scenario === "booking" ? bookingFlow(page, document, "react-export") : workFlow(page, document, "react-export"));
        if (scenario === "work-items") await independentWorkItems(page, document, "react-export");
      });
      await checked(`${name}/real-png-pdf-export`, () => renderedExports(revision, executablePath));
      await checked(`${name}/print-preview-style-geometry-parity`, () => printParity(page, document, origin, previewPath));
      await context.close();
    }
    await checked("no-browser-runtime-errors", async () => assert.deepEqual(browserErrors, []));
    await checked("no-external-resource-requests", async () => assert.deepEqual(requests, []));
  } finally {
    await browser?.close(); await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
    const finalSource = await sourceSnapshot();
    if (finalSource.aggregate !== source.aggregate) failures.push({ name: "source-changed-during-run", message: "Relevant source files changed during execution. Rerun after the implementation stabilizes." });
    const evidence = { schemaVersion: 1, runId: RUN_ID, startedAt, completedAt: new Date().toISOString(), git, source, finalSource, executablePath, browserVersion: browser?.version(), status: failures.length === 0 ? "passed" : "failed", assertions, failures, artifacts: artifactRecords, screenshots, commands: commandOutputs, limitations: ["This harness checks shared Preview HTML, an allow-scripts sandbox iframe, exported HTML, fresh extracted React ZIP builds, and actual PNG/PDF rendering; in-app editing and persistence are verified separately.", "Text resize is simulated by a 200% root font setting, with screenshots and measured bounds; 320 CSS px viewport measures actual reflow equivalent to a 1280px viewport at 400% zoom.", "Computed contrast covers these opaque reference styles. Native iOS/Android devices, assistive-technology review, and user research are not claimed.", "Loading, empty, and error reference pages are review scenarios selected explicitly; simulated submission pending/error/success is exercised through real controls. Playwright clock pauses the 450ms local timer only to capture pending screenshots, then advances it to observe failure and retries.", "These partial accessibility checks do not establish complete WCAG 2.2 AA conformance."] };
    await writeFile(path.join(OUTPUT, "evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`);
    console.log(`Evidence: ${relative(path.join(OUTPUT, "evidence.json"))} — ${evidence.status}; ${assertions.filter((item) => item.passed).length}/${assertions.length} checks`);
    if (failures.length > 0) process.exitCode = 1;
  }
}

void main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });

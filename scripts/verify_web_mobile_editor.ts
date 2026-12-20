import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { FrameLocator, Page } from "../apps/browser-runner/node_modules/playwright/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT = path.join(ROOT, "output/web-mobile-prototypes/editor");
const ORIGIN = process.argv[2] ?? "http://127.0.0.1:5187";
assert.ok(["127.0.0.1", "localhost"].includes(new URL(ORIGIN).hostname), "This acceptance harness only operates a local sample app");
const requireBrowser = createRequire(path.join(ROOT, "apps/browser-runner/package.json"));
const { chromium } = requireBrowser("playwright") as typeof import("../apps/browser-runner/node_modules/playwright/index.js");
const SOURCES = ["scripts/verify_web_mobile_editor.ts", "apps/product/src/client/App.tsx", "apps/product/src/client/WorkspaceShell.tsx", "apps/product/src/client/PrototypeDesignReview.tsx", "apps/product/src/client/prototype-design-review.css", "apps/product/src/client/model.ts", "apps/product/src/client/product-adapter.ts", "apps/product/src/client/preview-html.ts", "apps/product/src/client/InfiniteCanvas.tsx", "apps/product/src/client/workspace-state.ts", "apps/product/src/client/workspace.css", "apps/product/src/client/canvas-search.ts", "packages/prototype-artifacts/src/contracts.ts", "packages/prototype-artifacts/src/validation.ts", "packages/prototype-artifacts/src/ui-presentation.ts", "packages/prototype-artifacts/src/ui-quality.ts", "packages/prototype-artifacts/src/ui-renderer.ts", "packages/prototype-artifacts/src/ui-renderer-runtime.ts", "packages/prototype-artifacts/src/ui-renderer-css.ts", "packages/prototype-artifacts/src/ui-reference-prototypes.ts"];
const hash = (bytes: string | Buffer): string => createHash("sha256").update(bytes).digest("hex");
const relative = (filename: string): string => path.relative(ROOT, filename).replaceAll("\\", "/");
const checks: { name: string; passed: boolean; details?: unknown }[] = [];
const screenshots: { path: string; sha256: string; viewport: unknown }[] = [];
const writes: { method: string; url: string }[] = [];
const external: string[] = [];
const errors: string[] = [];
const downloads: unknown[] = [];
let activePage: Page | undefined;

async function snapshot(): Promise<{ aggregate: string; files: Record<string, string> }> { const files: Record<string, string> = {}; for (const file of SOURCES) files[file] = hash(await readFile(path.join(ROOT, file))); return { aggregate: hash(JSON.stringify(files)), files }; }
async function capture(page: Page, name: string): Promise<void> { const filename = path.join(OUTPUT, `${name}.png`); const bytes = await page.screenshot({ path: filename, fullPage: true, animations: "disabled" }); screenshots.push({ path: relative(filename), sha256: `sha256:${hash(bytes)}`, viewport: page.viewportSize() }); }
async function check(name: string, action: () => Promise<unknown>): Promise<void> { try { const details = await action(); checks.push({ name, passed: true, ...(details === undefined ? {} : { details }) }); console.log(`PASS ${name}`); } catch (error) { const message = error instanceof Error ? error.stack ?? error.message : String(error); checks.push({ name, passed: false, details: message }); console.error(`FAIL ${name}: ${message}`); if (activePage !== undefined && !activePage.isClosed()) { const filename = name.replaceAll(/[^a-z0-9-]+/gi, "-"); await capture(activePage, `failure-${filename}`); await writeFile(path.join(OUTPUT, `failure-${filename}.txt`), await activePage.locator("body").innerText()); } } }
async function openExample(page: Page, scenario: "Service booking" | "Work items", preset: "Web" | "Mobile"): Promise<void> {
  const url = new URL(ORIGIN);
  url.searchParams.set("editorFixtureScenario", scenario === "Service booking" ? "booking" : "work-items");
  url.searchParams.set("editorFixturePreset", preset.toLowerCase());
  await page.goto(url.href);
  await page.locator(".prototype-frame.kept,.prototype-frame.draft").waitFor(); await page.getByRole("button", { name: "Preview", exact: true }).waitFor();
  assert.equal(await page.locator(".sync-badge").innerText(), "Canvas unsaved");
  assert.equal(await page.getByRole("dialog", { name: /Model/ }).count(), 0);
}
async function selectObject(page: Page, title: string): Promise<void> {
  if (await page.getByRole("button", { name: "Close design review", exact: true }).isVisible()) await page.getByRole("button", { name: "Close design review", exact: true }).click();
  await page.getByLabel("More workspace tools", { exact: true }).click(); await page.getByRole("button", { name: "Search & organize", exact: true }).click();
  await page.getByPlaceholder("Search labels and artifact content…", { exact: true }).fill(title);
  const result = page.locator(".canvas-search-results button").filter({ has: page.locator("strong").filter({ hasText: new RegExp(`^${title.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) }) });
  await result.first().click(); await page.getByRole("button", { name: "Close Canvas organizer", exact: true }).click();
  await page.getByRole("button", { name: "Design review", exact: true }).click();
}

async function openWorkItem(frame: FrameLocator, name: string): Promise<void> {
  const trigger = frame.getByRole("button", { name, exact: true });
  await trigger.hover();
  await trigger.click();
  await frame.getByRole("heading", { name, level: 1, exact: true }).waitFor();
}

async function verifyEditedBooking(surface: Page | FrameLocator): Promise<void> {
  const screen = surface.getByRole("combobox", { name: "Review screen", exact: true });
  const name = surface.getByLabel("Your full name (required)", { exact: true });
  assert.equal(await screen.locator("option:checked").textContent(), "Contact details", "Open on the page selected in the editor");
  await name.waitFor();
  await screen.selectOption({ label: "Discover sessions" });
  await surface.getByRole("heading", { name: "A calmer hour, designed around you.", exact: true }).waitFor();
  await screen.selectOption({ label: "Contact details" });
  await name.waitFor();
}

async function main(): Promise<void> {
  await mkdir(OUTPUT, { recursive: true }); const startedAt = new Date().toISOString(); const source = await snapshot();
  // This browser-only entry supplies App's existing initialSnapshot prop; no product route or sample launcher is added.
  const fixtureRoot = path.join(ROOT, "apps/product/.vite");
  await mkdir(fixtureRoot, { recursive: true });
  const fixtureDirectory = await mkdtemp(path.join(fixtureRoot, "editor-acceptance-"));
  const fixtureEntry = path.join(fixtureDirectory, "entry.tsx");
  await writeFile(fixtureEntry, `import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "/src/client/App.tsx";
import { createLlmProductAdapter } from "/src/client/product-adapter.ts";
import "@fontsource-variable/inter";
import "/src/client/styles.css";
const params = new URLSearchParams(location.search);
const scenario = params.get("editorFixtureScenario");
const preset = params.get("editorFixturePreset");
const snapshot = (scenario === "booking" || scenario === "work-items") && (preset === "web" || preset === "mobile")
  ? await createLlmProductAdapter({ fetch: async () => { throw new Error("Editor fixtures must not call a model"); } }).createWorkspace({ intent: preset + " " + scenario + " reference example", preset, referenceScenario: scenario, placeholderId: "editor-reference", anchor: { x: 0, y: 0 } })
  : undefined;
createRoot(document.getElementById("root")!).render(<App initialSnapshot={snapshot} />);
`, "utf8");
  const executablePath = [process.env["CHROMIUM_PATH"], chromium.executablePath(), "C:/Program Files/Google/Chrome/Application/chrome.exe"].find((value) => value !== undefined && existsSync(value)); assert.ok(executablePath);
  const browser = await chromium.launch({ headless: true, executablePath });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", acceptDownloads: true });
  await context.addInitScript({ content: "globalThis.__name = (fn) => fn;" });
  await context.route("**/*", async (route) => {
    const request = route.request(); const url = new URL(request.url());
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method())) { writes.push({ method: request.method(), url: request.url() }); await route.abort(); }
    else if (url.origin === new URL(ORIGIN).origin && url.pathname === "/src/client/main.tsx") await route.fulfill({ contentType: "application/javascript", body: `import ${JSON.stringify(`/@fs/${fixtureEntry.replaceAll("\\", "/")}`)};` });
    else if (url.origin === new URL(ORIGIN).origin || ["file:", "blob:", "data:"].includes(url.protocol)) await route.continue();
    else { external.push(request.url()); await route.abort(); }
  });
  const page = await context.newPage(); page.setDefaultTimeout(15_000); page.on("pageerror", (error) => errors.push(error.message)); page.on("dialog", (dialog) => void dialog.accept());
  activePage = page;
  try {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      for (const scenario of ["Service booking", "Work items"] as const) for (const preset of ["Web", "Mobile"] as const) {
        await check(`${width}/${scenario}/${preset}/fixture-without-model-and-preview`, async () => {
          await page.goto(ORIGIN); await capture(page, `home-${scenario.replaceAll(" ", "-").toLowerCase()}-${preset.toLowerCase()}-${width}`); await openExample(page, scenario, preset);
          if (scenario === "Work items") assert.equal(await page.locator('[data-render-object$=":filter"] select').inputValue(), "all", "Canvas must display the declared initial filter state");
          assert.ok(await page.getByRole("button", { name: "Preview", exact: true }).isEnabled());
          await page.getByRole("button", { name: "Preview", exact: true }).click(); const dialog = page.locator("dialog.preview-dialog"); await dialog.waitFor();
          const frame = page.frameLocator("dialog.preview-dialog iframe"); await frame.locator("#prototype-page").waitFor();
          if (scenario === "Work items") assert.equal(await frame.getByLabel("Status", { exact: true }).inputValue(), "all", "Preview must agree with the Canvas initial filter state");
          assert.equal(await page.locator("dialog.preview-dialog iframe").getAttribute("sandbox"), "allow-scripts");
          if (scenario === "Work items") {
            await openWorkItem(frame, "Review accessibility checks");
            await frame.getByLabel("Accessibility decision (required)", { exact: true }).selectOption("accepted"); await frame.getByLabel("Accessibility review note (required)", { exact: true }).fill("Local editor check: keyboard and field labels reviewed.");
            await frame.getByRole("button", { name: "Save accessibility review", exact: true }).click(); await frame.getByRole("heading", { name: "Accessibility review recorded.", exact: true }).waitFor(); await frame.getByText("Decision: Accept these findings", { exact: true }).waitFor(); await capture(page, `Work-items-${preset}-${width}-accessibility-result`);
            await frame.getByRole("button", { name: "Return to work queue", exact: true }).click();
            await openWorkItem(frame, "Resolve support handoff");
            assert.equal(await frame.getByLabel("Handoff note (required)", { exact: true }).inputValue(), "", "Different work items cannot share notes");
            await frame.getByLabel("Support owner (required)", { exact: true }).selectOption("mina-chen"); await frame.getByLabel("Handoff note (required)", { exact: true }).fill("Local editor check: Mina covers the launch morning.");
            await frame.getByRole("button", { name: "Confirm support handoff", exact: true }).click(); await frame.getByRole("heading", { name: "Support has an owner and a plan.", exact: true }).waitFor(); await frame.getByText("Support owner: Mina Chen", { exact: true }).waitFor(); await capture(page, `Work-items-${preset}-${width}-handoff-result`);
          }
          await frame.getByRole("combobox", { name: "Review screen", exact: true }).selectOption({ label: scenario === "Service booking" ? "Choose a time" : "Review launch checklist" });
          await capture(page, `${scenario.replaceAll(" ", "-")}-${preset}-${width}-preview`);
          await frame.locator("#prototype-page").focus(); await page.keyboard.press("Escape"); await dialog.waitFor({ state: "detached" });
          assert.equal(await page.evaluate(() => window.document.activeElement?.getAttribute("aria-label")), "Preview");
          return { localStatus: await page.locator(".sync-badge").innerText(), focusRestored: true };
        });
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await check("edit-text-and-field-label-preview-and-downloaded-html", async () => {
      await openExample(page, "Service booking", "Web");
      await page.getByRole("button", { name: "Design review", exact: true }).click(); await page.getByRole("complementary", { name: "Prototype design review" }).waitFor();
      assert.equal(await page.getByRole("textbox", { name: "Primary task", exact: true }).inputValue(), "Find a session, choose a time, and confirm a booking."); await capture(page, "design-review-before-edit");
      await selectObject(page, "Make room for a quieter hour."); await page.getByRole("textbox", { name: "Text", exact: true }).fill("A calmer hour, designed around you.");
      await selectObject(page, "Full name"); await page.getByRole("textbox", { name: "Field label", exact: true }).fill("Your full name"); await capture(page, "field-label-edited");
      assert.equal(await page.locator(".sync-badge").innerText(), "Canvas unsaved");
      await page.getByRole("button", { name: "Close design review", exact: true }).click(); await page.getByRole("button", { name: "Preview", exact: true }).click();
      const frame = page.frameLocator("dialog.preview-dialog iframe");
      await verifyEditedBooking(frame);
      await frame.getByLabel("Your full name (required)", { exact: true }).focus(); await page.keyboard.press("Escape"); await page.locator("dialog.preview-dialog").waitFor({ state: "detached" }); assert.equal(await page.evaluate(() => window.document.activeElement?.getAttribute("aria-label")), "Preview");
      await page.getByRole("button", { name: "Design review", exact: true }).click();
      const downloadEvent = page.waitForEvent("download"); await page.getByRole("button", { name: "Download interactive HTML", exact: true }).click(); const download = await downloadEvent;
      const filename = path.join(OUTPUT, "edited-service-booking.html"); await download.saveAs(filename); const bytes = await readFile(filename);
      assert.ok(bytes.includes(Buffer.from("A calmer hour, designed around you."))); assert.ok(bytes.includes(Buffer.from("Your full name")));
      downloads.push({ path: relative(filename), suggestedFilename: download.suggestedFilename(), sha256: `sha256:${hash(bytes)}`, bytes: bytes.length });
      const exported = await context.newPage();
      exported.on("pageerror", (error) => errors.push(error.message));
      try {
        await exported.goto(pathToFileURL(filename).href);
        await verifyEditedBooking(exported);
        await capture(exported, "downloaded-html-edited-label");
      } finally {
        await exported.close();
      }
      return { editedText: "A calmer hour, designed around you.", editedFieldLabel: "Your full name", localStatus: await page.locator(".sync-badge").innerText(), downloadVerified: true };
    });
    await check("no-model-or-business-network-writes", async () => assert.deepEqual(writes, []));
    await check("no-external-resource-requests", async () => assert.deepEqual(external, []));
    await check("no-runtime-errors", async () => assert.deepEqual(errors, []));
  } finally {
    await browser.close();
    assert.equal(path.dirname(fixtureDirectory), fixtureRoot);
    await rm(fixtureDirectory, { recursive: true, force: true });
    const finalSource = await snapshot();
    if (source.aggregate !== finalSource.aggregate) checks.push({ name: "source-stable-during-run", passed: false, details: "Relevant client/runtime sources changed; rerun after changes settle." });
    const evidence = { schemaVersion: 1, startedAt, completedAt: new Date().toISOString(), origin: ORIGIN, gitHead: execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim(), source, finalSource, status: checks.every((item) => item.passed) ? "passed" : "failed", checks, screenshots, downloads, blockedNetworkWrites: writes, externalRequests: external, runtimeErrors: errors, limitations: ["Uses a fresh local browser context and reference snapshots injected through App's existing initialSnapshot prop; no business or model request is sent.", "This verifies development-local UI editing, Preview, and browser download. Connected server persistence has a separate integration acceptance.", "Mobile checks cover a 390 CSS px browser viewport, not a native device."] };
    await writeFile(path.join(OUTPUT, "evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`); console.log(`Editor evidence ${evidence.status}: ${checks.filter((item) => item.passed).length}/${checks.length}`); if (evidence.status !== "passed") process.exitCode = 1;
  }
}
void main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });

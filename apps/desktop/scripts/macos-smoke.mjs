import { log } from "node:console";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { setTimeout as delay } from "node:timers/promises";
import { URL } from "node:url";

const require = createRequire(new URL("../../browser-runner/package.json", import.meta.url));
const { _electron: electron } = require("playwright");

const executablePath = process.argv.at(-1);
if (executablePath === undefined || executablePath === "--") throw new Error("Pass the packaged Canvas executable path.");

const userData = mkdtempSync(join(tmpdir(), "canvas-macos-smoke-"));
let application;
let applicationClosed = false;

function withTimeout(promise, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out.`)), timeoutMs);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

async function waitForWindowCount(expected, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const count = await withTimeout(
      application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
      2_000,
      "Reading main window count",
    );
    if (count === expected) return;
    await delay(100);
  }
  throw new Error(`Expected ${expected} Canvas window(s).`);
}

async function waitForRendererWindow(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const count = await withTimeout(
      application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
      2_000,
      "Reading recreated window count",
    );
    const windows = application.windows();
    if (count === 1 && windows.length === 1) return windows[0];
    await delay(100);
  }
  throw new Error("Canvas created no usable renderer window.");
}

async function clickMenu(menuLabel, itemLabel) {
  const windowCount = await application.evaluate(({ BrowserWindow, Menu }, input) => {
    const menu = Menu.getApplicationMenu()?.items.find((item) => item.label === input.menuLabel);
    const item = menu?.submenu?.items.find((candidate) => candidate.label === input.itemLabel);
    if (item?.click === undefined) throw new Error(`Menu item ${input.menuLabel} > ${input.itemLabel} is unavailable.`);
    const focusedWindow = BrowserWindow.getFocusedWindow();
    item.click({ triggeredByAccelerator: false }, focusedWindow, focusedWindow?.webContents);
    return BrowserWindow.getAllWindows().length;
  }, { menuLabel, itemLabel });
  log(`Smoke: invoked ${menuLabel} > ${itemLabel}; main window count=${windowCount}.`);
}

async function closeCurrentWindow(page) {
  const closed = page.waitForEvent("close", { timeout: 15_000 });
  await withTimeout(application.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    globalThis.setTimeout(() => window?.close(), 0);
  }), 5_000, "Scheduling window close");
  await closed;
}

try {
  application = await electron.launch({
    executablePath,
    args: [`--user-data-dir=${userData}`],
    timeout: 30_000,
  });
  application.once("close", () => { applicationClosed = true; });

  const initialWindow = await application.firstWindow({ timeout: 30_000 });
  await initialWindow.waitForLoadState("domcontentloaded");
  await initialWindow.waitForFunction(() => globalThis.canvasDesktop?.platform === "darwin");
  if (await initialWindow.title() !== "Canvas") throw new Error("Packaged window title is not Canvas.");
  await initialWindow.getByRole("heading", { name: "Start your Canvas workspace" }).waitFor();
  log("Smoke: packaged window and renderer are ready.");

  const menuLabels = await application.evaluate(({ Menu }) => Menu.getApplicationMenu()?.items.map((item) => item.label) ?? []);
  for (const label of ["Canvas", "File", "Edit", "View", "Window"]) {
    if (!menuLabels.includes(label)) throw new Error(`Native ${label} menu is missing.`);
  }
  log("Smoke: native application menus are present.");

  await clickMenu("Canvas", "Settings…");
  const initialSettings = initialWindow.getByRole("dialog", { name: "Model connection" });
  await initialSettings.waitFor();
  await initialWindow.keyboard.press("Escape");
  await initialSettings.waitFor({ state: "hidden" });
  log("Smoke: native Settings action reached the renderer.");

  await closeCurrentWindow(initialWindow);
  await waitForWindowCount(0);
  log("Smoke: closing the final window keeps the application alive.");

  await clickMenu("Canvas", "Settings…");
  const settingsWindow = await waitForRendererWindow();
  await settingsWindow.waitForLoadState("domcontentloaded");
  await settingsWindow.getByRole("dialog", { name: "Model connection" }).waitFor();
  await waitForWindowCount(1);
  log("Smoke: zero-window Settings action was delivered after renderer-ready.");
  await settingsWindow.keyboard.press("Escape");
  await closeCurrentWindow(settingsWindow);
  await waitForWindowCount(0);

  await clickMenu("File", "New Canvas");
  const reopenedWindow = await waitForRendererWindow();
  await reopenedWindow.getByRole("heading", { name: "Start your Canvas workspace" }).waitFor();
  await waitForWindowCount(1);
  log("Smoke: zero-window New Canvas action recreated the window.");

  await clickMenu("Canvas", "Canvas Account");
  await reopenedWindow.getByRole("dialog", { name: "Canvas account" }).waitFor();
  await reopenedWindow.keyboard.press("Escape");
  log("Smoke: native Account action reached the renderer.");

  const closed = application.waitForEvent("close", { timeout: 30_000 });
  await withTimeout(application.evaluate(({ app }) => {
    globalThis.setTimeout(() => app.quit(), 0);
  }), 5_000, "Scheduling application quit");
  await closed;
  log("Smoke: application quit completed after renderer flush.");
  log("Packaged macOS lifecycle smoke passed.");
} finally {
  if (application !== undefined && !applicationClosed) {
    await withTimeout(application.close(), 5_000, "Electron cleanup").catch(() => {
      application.process().kill("SIGKILL");
    });
    await delay(500);
  }
  rmSync(userData, { force: true, recursive: true });
}

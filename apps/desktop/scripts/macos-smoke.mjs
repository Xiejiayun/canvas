import { log } from "node:console";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { URL } from "node:url";

const require = createRequire(new URL("../../browser-runner/package.json", import.meta.url));
const { _electron: electron } = require("playwright");

const executablePath = process.argv.at(-1);
if (executablePath === undefined || executablePath === "--") throw new Error("Pass the packaged Canvas executable path.");

const userData = mkdtempSync(join(tmpdir(), "canvas-macos-smoke-"));
let application;
let applicationClosed = false;

async function waitForWindowCount(expected, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const count = await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
    if (count === expected) return;
    await delay(100);
  }
  throw new Error(`Expected ${expected} Canvas window(s).`);
}

async function clickMenu(menuLabel, itemLabel) {
  await application.evaluate(({ Menu }, input) => {
    const menu = Menu.getApplicationMenu()?.items.find((item) => item.label === input.menuLabel);
    const item = menu?.submenu?.items.find((candidate) => candidate.label === input.itemLabel);
    if (item?.click === undefined) throw new Error(`Menu item ${input.menuLabel} > ${input.itemLabel} is unavailable.`);
    item.click();
  }, { menuLabel, itemLabel });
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

  const menuLabels = await application.evaluate(({ Menu }) => Menu.getApplicationMenu()?.items.map((item) => item.label) ?? []);
  for (const label of ["Canvas", "File", "Edit", "View", "Window"]) {
    if (!menuLabels.includes(label)) throw new Error(`Native ${label} menu is missing.`);
  }

  await clickMenu("Canvas", "Settings…");
  const initialSettings = initialWindow.getByRole("dialog", { name: "Model connection" });
  await initialSettings.waitFor();
  await initialWindow.keyboard.press("Escape");
  await initialSettings.waitFor({ state: "hidden" });

  await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await waitForWindowCount(0);

  const settingsWindowPromise = application.waitForEvent("window", { timeout: 30_000 });
  await clickMenu("Canvas", "Settings…");
  const settingsWindow = await settingsWindowPromise;
  await settingsWindow.waitForLoadState("domcontentloaded");
  await settingsWindow.getByRole("dialog", { name: "Model connection" }).waitFor();
  await waitForWindowCount(1);
  await settingsWindow.keyboard.press("Escape");
  await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await waitForWindowCount(0);

  const reopenedWindowPromise = application.waitForEvent("window", { timeout: 30_000 });
  await clickMenu("File", "New Canvas");
  const reopenedWindow = await reopenedWindowPromise;
  await reopenedWindow.getByRole("heading", { name: "Start your Canvas workspace" }).waitFor();
  await waitForWindowCount(1);

  await clickMenu("Canvas", "Canvas Account");
  await reopenedWindow.getByRole("dialog", { name: "Canvas account" }).waitFor();
  await reopenedWindow.keyboard.press("Escape");

  const closed = application.waitForEvent("close", { timeout: 30_000 });
  await application.evaluate(({ app }) => app.quit()).catch(() => undefined);
  await closed;
  log("Packaged macOS lifecycle smoke passed.");
} finally {
  if (application !== undefined && !applicationClosed) await application.close().catch(() => undefined);
  rmSync(userData, { force: true, recursive: true });
}

/** Opt-in real generation from a user-supplied design image; assets/evidence stay under ignored output/. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve, join } from "node:path";
import { CopilotPrototypeGenerationProvider } from "../packages/product-runtime/src/copilot-prototype-generation-provider.js";
import { HttpHtmlAppInspector } from "../packages/product-runtime/src/html-app-inspector.js";
import { inspectImageBytes } from "../packages/product-runtime/src/workflow-image-provider.js";
import { parsePrototypeGenerationImages } from "../packages/product-runtime/src/generation-images.js";
import { renderHtmlPrototypeHtml, validatePrototypeArtifactDocument, type HtmlPrototypeDocument } from "../packages/prototype-artifacts/src/index.js";

const root = resolve(process.cwd()), output = join(root, "output/html-app-quality/reference-design");
const reference = process.env.CANVAS_DESIGN_REFERENCE;
if (!reference) throw new Error("Set CANVAS_DESIGN_REFERENCE to the user-supplied PNG/JPEG/WebP design image.");

async function main() {
  await mkdir(output, { recursive: true });
  const image = async (path: string, name: string, role: "reference" | "asset") => {
    const bytes = await readFile(path), inspected = inspectImageBytes(bytes);
    return { revisionId: `local-image:${name}`, name, role, mediaType: inspected.mediaType, width: inspected.width, height: inspected.height, base64: bytes.toString("base64") };
  };
  const images = parsePrototypeGenerationImages([
    await image(reference!, "iOS design reference", "reference"),
    await image(join(output, "landscape.jpg"), "Topic landscape photo", "asset"),
    await image(join(output, "portrait.jpg"), "Mia portrait photo", "asset"),
  ]);
  const editPath = process.env.CANVAS_DESIGN_EDIT_SOURCE;
  const original = editPath ? JSON.parse(await readFile(resolve(editPath), "utf8")) as HtmlPrototypeDocument : undefined;
  if (original !== undefined) { validatePrototypeArtifactDocument(original); assert.equal(original.kind, "html"); }
  const feedback = process.env.CANVAS_DESIGN_FEEDBACK ? await readFile(resolve(process.env.CANVAS_DESIGN_FEEDBACK), "utf8") : "";
  const token = (await promisify(execFile)("gh", ["auth", "token", "--hostname", "github.com"], { windowsHide: true })).stdout.trim();
  const inspector = new HttpHtmlAppInspector({ baseUrl: process.env.CANVAS_QUALITY_RENDERER_URL ?? "http://127.0.0.1:13203", tokenFile: join(root, "output/html-app-quality/runtime/inspector-token"), timeoutMs: 60_000 });
  let sequence = 0;
  const report: Record<string, unknown> = { status: "running", startedAt: new Date().toISOString(), reference: "user-supplied iOS design", inference: "real GitHub Copilot", model: "gpt-5.6-sol", checks: [] };
  const save = async () => writeFile(join(output, "result.json"), JSON.stringify(report, null, 2)); await save();
  const provider = new CopilotPrototypeGenerationProvider({ tokenProvider: async () => token, model: "gpt-5.6-sol", timeoutMs: 600_000,
    htmlAppInspector: { async inspect(input) {
      const prefix = `review-${String(++sequence).padStart(3, "0")}-${input.viewport.width}`;
      await writeFile(join(output, `${prefix}-source.html`), input.html);
      const result = await inspector.inspect(input); report.renderer = result.rendererVersion;
      await writeFile(join(output, `${prefix}.json`), JSON.stringify({ ...result, screenshots: result.screenshots.map(({ base64: _base64, ...rest }) => { void _base64; return rest; }) }, null, 2));
      for (const screenshot of result.screenshots) await writeFile(join(output, `${prefix}-${screenshot.label}.png`), Buffer.from(screenshot.base64, "base64"));
      console.log(`INSPECT ${prefix} errors=${result.findings.filter(item => item.severity === "error").length} warnings=${result.findings.filter(item => item.severity === "warning").length}`);
      return result;
    } },
  });
  try {
    console.log("GENERATE reference-driven iOS App");
    const result = await provider.generate({ prototypeId: original?.prototypeId ?? "reference-language-app", kind: "mobile", now: new Date().toISOString(), referenceImages: images,
      ...(original === undefined ? {} : { artifactEdit: { document: original, scope: "prototype" as const, semanticObjectIds: [] } }),
      intent: "根据附带的 iOS 三屏参考图，为‘慢慢说’制作同等设计完成度的中文英语口语练习 App。认真看参考图：奶油白、松绿、浅杏和雾紫；英文字体优雅，中文清晰；有生活化照片、有足够留白、有明显的字号层级，三屏构图有变化，绝不能做成三页重复卡片的管理后台。做一个真实可交互的单 HTML 入口，三个独立视图：发现（风景主题卡、自然的个性化问候和话题选择）、练习（松绿沉浸界面、大幅 Mia 人物照片、英文转写和波形、练习状态）、收获（今日表达、周进展和分层课程）。将提供的两张真实图片素材用于风景和人物，不要把完整参考截图贴成页面。手机底部导航清晰，处理安全区，主操作可触达，桌面也要有经过设计的布局。默认在发现页，id start-practice 按钮进入练习页；练习页 id finish-practice 按钮进入收获页并把 id practice-count 从0变成1，显示这次练习所得；id nav-discover 可回到发现。课程查看与话题切换有实际本地反馈。这里只做可点击的本地练习演示，不假装已经接通真人、语音识别或云端AI对话。所有中文文案自然具体。不要问问题，请从首屏设计开始，看实际截图与参考图比较后不断调整，完成全部视图并提交完整源码。",
      ...(original === undefined ? {} : { intent: `打磨现有“慢慢说”App，保留已有三视图、真实图片、功能和artifact身份，不重建新的App。按照原始参考图和人工视觉审查修复以下具体问题：\n${feedback}\n在390、320和1280宽度逐屏截图检查，使用每次操作后的图片查看中间练习屏，不只看首页和最后一屏。测试话题切换、开始练习、完成练习计数、课程查看、返回发现。修正所有遮挡与不实文案，保持原有语义和素材，输出完整改后源码。` }),
      onProgress(progress) {
        void writeFile(join(output, "progress.json"), JSON.stringify({ steps: progress.steps, tools: progress.tools, pages: progress.pages }, null, 2));
        if (progress.pagePreview) void writeFile(join(output, "published-candidate.json"), JSON.stringify(progress.pagePreview.document, null, 2));
      },
    });
    assert.equal(result.document.kind, "html"); if (result.document.kind !== "html") throw new Error("Expected HTML App");
    assert.equal(result.document.files.filter(file => file.path.startsWith("canvas-assets/images/")).length, 2, "Both actual photo assets must survive in canonical source");
    await writeFile(join(output, "document.json"), JSON.stringify(result.document, null, 2));
    const html = renderHtmlPrototypeHtml(result.document); await writeFile(join(output, "app.html"), html);
    const { chromium } = createRequire(join(root, "apps/browser-runner/package.json"))("playwright") as typeof import("../apps/browser-runner/node_modules/playwright/index.js");
    const browser = await chromium.launch({ headless: true });
    try {
      for (const width of [390, 320, 1280]) {
        const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: "reduce" });
        try {
          await page.setContent(html); await page.locator('#canvas-html-app[data-canvas-html-ready="true"]').waitFor();
          const app = page.frameLocator("#canvas-html-app");
          for (const view of ["discover", "practice", "growth"]) {
            if (view === "practice") await app.locator("#start-practice").click();
            if (view === "growth") { await app.locator("#finish-practice").click(); assert.equal((await app.locator("#practice-count").innerText()).trim(), "1"); }
            await app.locator("body").evaluate(async () => { await document.fonts.ready; await Promise.allSettled([...document.images].map(image => image.decode())); });
            const overflow = await app.locator("html").evaluate(element => element.scrollWidth - element.clientWidth);
            assert.ok(overflow <= 2, `${view} overflows at ${width}px`);
            assert.equal(await page.locator("#canvas-html-app").getAttribute("data-canvas-html-error"), null);
            await page.screenshot({ path: join(output, `${view}-${width}.png`), animations: "disabled" });
            (report.checks as unknown[]).push({ view, width, overflow, status: "passed" }); await save();
          }
          await app.locator("#nav-discover").click(); await app.locator("#start-practice").waitFor();
          console.log(`PASS reference App ${width}px three-view journey`);
        } finally { await page.close(); }
      }
    } finally { await browser.close(); }
    report.status = "passed"; report.finishedAt = new Date().toISOString(); report.inspections = sequence; await save();
  } catch (error) { report.status = "failed"; report.error = error instanceof Error ? error.message : String(error); await save(); throw error; }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

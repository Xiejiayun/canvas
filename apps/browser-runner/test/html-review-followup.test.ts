import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createCopilotLiveRenderer } from "../../../scripts/copilot-live-workspace.js";
import { HttpHtmlAppInspector } from "../../../packages/product-runtime/src/html-app-inspector.js";
import { OpenAiPrototypeGenerationProvider } from "../../../packages/product-runtime/src/prototype-generation-provider.js";
import { htmlDesignBriefFixture, isHtmlDesignRequest } from "../../../packages/product-runtime/test/fixtures/html-design.js";
import type { HtmlAppInspection } from "@societas/browser-protocol";

test("real browser review completes a missed booking journey on the unchanged source", { timeout: 120_000 }, async () => {
  const renderer = await createCopilotLiveRenderer();
  const client = new HttpHtmlAppInspector({ baseUrl: renderer.configuration.baseUrl, tokenFile: "test-only", readToken: async () => renderer.configuration.token, timeoutMs: 60_000 });
  const output = fileURLToPath(new URL("../../../output/html-review-followup/", import.meta.url));
  const inspections: HtmlAppInspection[] = [];
  let generations = 0, reviews = 0;
  const source = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Local booking test</title>
    <style>body{font:16px system-ui;margin:16px}form{display:grid;gap:12px;max-width:480px}label{display:grid;gap:4px}input,button{box-sizing:border-box;min-height:44px;font:inherit;width:100%}input[type=radio]{width:24px}button{padding:10px} [hidden]{display:none!important}</style></head>
    <body><h1>Local booking test</h1><form id="form" novalidate>
    <label>Name<input id="name" required></label><label>Phone<input id="phone" required></label><label>Address<input id="address" required></label><label>Date<input id="date" type="date" required></label>
    <label><input id="time" type="radio" name="time" required>09:00–11:00</label><p id="error" role="alert" hidden>Complete the required fields and use a valid phone.</p><button id="submit">Generate local request</button></form>
    <section id="result" hidden><h2>Request saved locally, not sent</h2><p id="summary"></p><button id="edit">Return to edit</button></section>
    <script>const form=document.querySelector('#form'),result=document.querySelector('#result'),error=document.querySelector('#error');
    form.addEventListener('submit',event=>{event.preventDefault();const valid=['name','address','date'].every(id=>document.getElementById(id).value)&&/^1[3-9]\\d{9}$/.test(document.querySelector('#phone').value)&&document.querySelector('#time').checked;
    error.hidden=!!valid;if(!valid)return;document.querySelector('#summary').textContent=document.querySelector('#name').value+' | '+document.querySelector('#phone').value+' | 199';form.hidden=true;result.hidden=false;});
    document.querySelector('#edit').onclick=()=>{result.hidden=true;form.hidden=false;};</script></body></html>`;
  const fill = (selector: string, value: string) => ({ entrypoint: "index.html", width: 390, type: "fill", selector, value, key: null, expect: null });
  const click = (selector: string, expect: { selector: string; state: string; value: string | null } | null = null) => ({ entrypoint: "index.html", width: 390, type: "click", selector, value: null, key: null, expect });
  const first = [click("#submit", { selector: "#error", state: "visible", value: null }), fill("#name", "Alex"), fill("#phone", "123"), fill("#address", "Shanghai"), fill("#date", "2099-12-31"), click("#time"), click("#submit"), fill("#phone", "13800138000")];
  const followUp = [fill("#name", "Alex"), fill("#phone", "13800138000"), fill("#address", "Shanghai"), fill("#date", "2099-12-31"), click("#time"),
    click("#submit", { selector: "#summary", state: "text", value: "Alex | 13800138000 | 199" }), click("#edit", { selector: "#form", state: "visible", value: null }), click("#submit", { selector: "#result", state: "visible", value: null })];
  try {
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://controlled-model.invalid/v1", model: "controlled-fixture", protocol: "openai-responses", timeoutMs: 60_000,
      htmlAppInspector: { async inspect(input) { const result = await client.inspect(input); inspections.push(result); return result; } },
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        let response: unknown;
        if (isHtmlDesignRequest(body)) response = htmlDesignBriefFixture();
        else if (body.text?.format?.name === "canvas_html_visual_review") {
          reviews++;
          if (reviews === 3) {
            assert.equal(body.text.format.schema.properties.probes.maxItems, 0);
            const result = inspections.at(-1)!;
            assert.equal(result.probes.length, 8);
            assert.ok(result.probes.every(probe => probe.status === "passed"), JSON.stringify(result.probes));
            assert.ok(result.probes.slice(5).every(probe => probe.expect !== undefined), "Submit, edit and resubmit must assert business state changes");
          }
          response = { approved: reviews === 3, feedback: reviews < 3 ? "Controlled reviewer: complete the missing result/edit journey before approval." : "Controlled reviewer: submit, edit and retained-input resubmit are verified.", probes: reviews === 1 ? first : reviews === 2 ? followUp : [] };
        } else {
          generations++;
          response = { name: "Local booking test", preset: "web", defaultViewport: { width: 1280, height: 800 }, entrypoint: "index.html", files: [{ path: "index.html", content: source }] };
        }
        return new Response(JSON.stringify({ output: [{ content: [{ type: "output_text", text: JSON.stringify(response) }] }] }), { status: 200 });
      },
    });
    const result = await provider.generate({ kind: "web", prototypeId: "same-source-review", intent: "Make a local booking form with required fields, an unsent result and return to edit.", now: "2026-11-03" });
    assert.equal(generations, 1);
    assert.equal(reviews, 3);
    assert.equal(inspections.length, 4);
    assert.equal(new Set(inspections.map(inspection => inspection.htmlContentHash)).size, 1);
    assert.deepEqual(result.progress?.warnings ?? [], []);
    assert.equal(result.progress?.steps.find(step => step.id === "review")?.status, "complete");
    await mkdir(output, { recursive: true });
    for (const [run, inspection] of inspections.entries()) for (const [index, screenshot] of inspection.screenshots.entries()) await writeFile(`${output}/${run + 1}-${index}-${screenshot.label}.png`, Buffer.from(screenshot.base64, "base64"));
    await writeFile(`${output}/result.json`, JSON.stringify({ passed: true, model: "controlled responses; no live inference or human acceptance", browser: "real authenticated HTTP renderer", generations, reviews,
      inspections: inspections.map(inspection => ({ ...inspection, screenshots: inspection.screenshots.map(({ base64, ...image }) => { void base64; return image; }) })) }, null, 2));
  } finally { await renderer.close(); }
});

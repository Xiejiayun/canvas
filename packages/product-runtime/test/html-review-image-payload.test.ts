import assert from "node:assert/strict";
import test from "node:test";
import { OpenAiPrototypeGenerationProvider } from "../src/prototype-generation-provider.js";
import { htmlInspectorFixture } from "./fixtures/html-inspector.js";
import { htmlAppResponse } from "./fixtures/html-app.js";
import { htmlDesignBriefFixture, isHtmlDesignRequest } from "./fixtures/html-design.js";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const input = { kind: "web" as const, prototypeId: "image-payload", intent: "Build a local booking prototype", now: "2026-11-03T00:00:00.000Z" };

for (const protocol of ["openai-responses", "openai-chat-completions"] as const) {
  for (const sameDimensions of [true, false]) test(`${protocol} ${sameDimensions ? "shares identical rendered pixels" : "keeps different screenshot dimensions separate"} while retaining every state and supplied reference`, async () => {
    const base = htmlInspectorFixture();
    let reviews = 0;
    const reviewParts: Array<Array<{ type: string; text?: string; image_url?: string | { url: string } }>> = [];
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
      // Controlled inspection records exercise request serialization only, not visual quality.
      htmlAppInspector: { async inspect(request) {
        const result = await base.inspect(request);
        result.screenshots = result.screenshots.map((image, index) => ({ ...image, width: !sameDimensions && index === 2 ? 2 : 1, height: 1,
          base64: index === 0 ? png : "ZGlmZmVyZW50LWltYWdlLWZpeHR1cmU=" }));
        return result;
      } },
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        const format = protocol === "openai-responses" ? body.text.format.name : body.response_format.json_schema.name;
        let value: unknown = isHtmlDesignRequest(body) ? htmlDesignBriefFixture() : htmlAppResponse();
        if (format === "canvas_html_visual_review") {
          reviews++;
          const parts = (protocol === "openai-responses" ? body.input[0].content : body.messages[1].content) as Array<{ type: string; text?: string; image_url?: string | { url: string } }>;
          reviewParts.push(parts);
          if (reviews === 1) {
            value = { approved: true, feedback: "Check the local booking outcome and repeated action.", probes: [
              { entrypoint: "index.html", width: 390, type: "click", selector: "#book", value: null, key: null, expect: { selector: "#status", state: "text", value: "Booking confirmed locally" } },
              { entrypoint: "index.html", width: 390, type: "press", selector: "#book", value: null, key: "Tab", expect: null },
            ] };
          } else {
            value = { approved: true, feedback: "The recorded local booking result is complete.", probes: [] };
          }
        }
        const text = JSON.stringify(value);
        return Response.json(protocol === "openai-responses" ? { output: [{ content: [{ type: "output_text", text }] }] } : { choices: [{ message: { content: text } }] });
      },
    });
    const result = await provider.generate({ ...input, referenceImages: ["first", "second"].map(name => ({ revisionId: name, name, role: "reference" as const, mediaType: "image/png" as const, width: 1, height: 1, base64: png })) });
    assert.equal(reviews, 2);
    assert.equal(result.progress?.warnings?.length ?? 0, 0);
    // Assert outside the model callback: provider error handling must not turn a
    // failing test assertion into an ordinary unavailable-review warning.
    for (const parts of reviewParts) {
      const urls = parts.filter(part => part.type === "input_image" || part.type === "image_url").map(part => typeof part.image_url === "string" ? part.image_url : part.image_url!.url);
      assert.equal(urls.filter(url => url === `data:image/png;base64,${png}`).length, 4,
        "Two supplied references and two separate layout viewports must retain their own image input");
    }
    const parts = reviewParts[1]!;
    const descriptions = parts.filter(part => part.text?.startsWith("Image ")).map(part => part.text!);
    assert.equal(parts.filter(part => part.type === "input_image" || part.type === "image_url").length, sameDimensions ? 5 : 6,
      "Only identical bytes and identical screenshot dimensions can share an image input");
    assert.equal(descriptions.length, 6, "Both references and all four inspected states remain identified");
    assert.match(descriptions[4]!, /Image 5: index\.html.*390x844.*after-probe-1/);
    assert.match(descriptions[5]!, /Image 6: index\.html.*390x844.*after-probes/);
    if (sameDimensions) assert.match(descriptions[5]!, /identical.*Image 5/i);
    else assert.doesNotMatch(descriptions[5]!, /identical/i);
    assert.match(parts[0]!.text!, /"type":"click".*"status":"passed"/);
    assert.match(parts[0]!.text!, /"type":"press".*"status":"passed"/);
  });
}

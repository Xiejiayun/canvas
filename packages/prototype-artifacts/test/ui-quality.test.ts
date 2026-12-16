import assert from "node:assert/strict";
import test from "node:test";
import { evaluateUiPrototype } from "../src/ui-quality.js";
import type { UiPrototypeDocument } from "../src/contracts.js";

function fixture(): UiPrototypeDocument {
  return {
    schemaVersion: 1, kind: "ui", prototypeId: "quality", name: "Booking", preset: "mobile", defaultViewport: { width: 390, height: 844 }, pageOrder: ["start", "done"], createdAt: "2026-09-13T00:00:00.000Z", updatedAt: "2026-09-13T00:00:00.000Z",
    experience: { version: 1, platform: "mobile-web", layout: "responsive", tokens: { ink: "#172033", paper: "#ffffff" }, brief: { originalPrompt: "Book a session", audience: "Residents", primaryTask: "Book", artDirection: "Calm", assumptions: ["Browser simulation"] }, flows: [{ name: "Book", entryPageId: "start", completionPageId: "done" }], initialState: { available: "yes" } },
    pages: {
      start: { id: "start", name: "Start", width: 390, height: 844, rootNodeIds: ["root"], nodes: {
        root: { id: "root", type: "container", x: 0, y: 0, width: 390, height: 844, layout: "vertical", childIds: ["title", "email", "submit"], presentation: { background: "token:paper", color: "token:ink" } },
        title: { id: "title", type: "text", parentId: "root", x: 24, y: 24, width: 300, height: 80, text: "A place for you", fontSize: 24 },
        email: { id: "email", type: "input", parentId: "root", x: 24, y: 130, width: 300, height: 56, placeholder: "you@example.com", label: "Email", inputType: "email", formId: "booking", fieldName: "email", required: true },
        submit: { id: "submit", type: "button", parentId: "root", x: 24, y: 210, width: 300, height: 48, label: "Confirm", action: { type: "submit", formId: "booking", successPageId: "done" } },
      } },
      done: { id: "done", name: "Done", width: 390, height: 844, rootNodeIds: ["success"], nodes: { success: { id: "success", type: "text", x: 24, y: 24, width: 300, height: 80, text: "Confirmed locally", fontSize: 24 } }, state: "success" },
    },
  };
}

test("quality evaluation is deterministic and keeps render and native evidence unclaimed", () => {
  const report = evaluateUiPrototype(fixture());
  assert.deepEqual(report, evaluateUiPrototype(fixture()));
  assert.equal(report.automatedStatus, "passed");
  assert.equal(report.renderStatus, "not-evaluated");
  assert.deepEqual(report.capabilities, { environment: "browser-simulation", layout: "responsive", interactions: ["submit"], realNetworkActions: false, nativePlatformValidation: false });
  assert.match(report.limitations.join(" "), /do not establish WCAG AA conformance/);
});

test("quality finds unreachable flows, placeholder-only fields, dead actions and tiny mobile targets", () => {
  const document = fixture();
  const page = document.pages["start"]!;
  const input = page.nodes["email"]!;
  if (input.type !== "input") throw new Error("input");
  delete input.label;
  const submit = page.nodes["submit"]!;
  if (submit.type !== "button") throw new Error("button");
  delete submit.action; submit.width = 20; submit.height = 20;
  const findings = evaluateUiPrototype(document).findings;
  for (const code of ["flow-unreachable", "accessible-label", "action-target", "target-size"]) assert.ok(findings.some((finding) => finding.code === code && finding.severity === "error"), code);
});

test("required flows hidden by unreachable declared state are not reported reachable", () => {
  const document = fixture();
  document.pages["start"]!.nodes["submit"]!.visibleWhen = { key: "available", operator: "equals", value: "no" };
  assert.ok(evaluateUiPrototype(document).findings.some((finding) => finding.code === "flow-unreachable"));
});

test("known contrast includes inherited token colors and the correct large bold text threshold", () => {
  const document = fixture();
  const title = document.pages["start"]!.nodes["title"]!;
  if (title.type !== "text") throw new Error("text");
  title.fontSize = 16; title.presentation = { color: "#999999" };
  assert.ok(evaluateUiPrototype(document).findings.some((finding) => finding.code === "contrast-text" && finding.nodeId === "title"));
  title.presentation = { color: "#888888", fontSize: 19, fontWeight: 700 };
  assert.ok(!evaluateUiPrototype(document).findings.some((finding) => finding.code === "contrast-text" && finding.nodeId === "title"));
  title.presentation.fontWeight = 400;
  assert.ok(evaluateUiPrototype(document).findings.some((finding) => finding.code === "contrast-text" && finding.nodeId === "title"));
  title.presentation = { color: "rgba(0, 0, 0, .5)" };
  assert.ok(evaluateUiPrototype(document).findings.some((finding) => finding.code === "contrast-unknown"));
});

test("unresolved token references, literal token drift and unsupported responsive layouts are visible", () => {
  const document = fixture();
  const root = document.pages["start"]!.nodes["root"]!;
  if (root.type !== "container") throw new Error("container");
  root.layout = "free";
  root.presentation = { background: "#ffffff", color: "token:missing" };
  const findings = evaluateUiPrototype(document).findings;
  for (const code of ["token-unresolved", "token-drift", "layout-unsupported"]) assert.ok(findings.some((finding) => finding.code === code), code);
});

test("token-drift checks tokenizable style properties without false-positiving on enum presentation fields like align", () => {
  const document = fixture();
  document.experience!.tokens["alignmentWord"] = "left";
  document.experience!.tokens["headingSize"] = 24;
  const title = document.pages["start"]!.nodes["title"]!;
  if (title.type !== "text") throw new Error("text");
  title.presentation = { align: "left", color: "token:ink" };
  const cleanFindings = evaluateUiPrototype(document).findings;
  assert.ok(!cleanFindings.some((finding) => finding.code === "token-drift" && finding.nodeId === "title"));

  title.presentation = { align: "left", color: "token:ink", fontSize: 24 };
  const driftFindings = evaluateUiPrototype(document).findings;
  assert.ok(driftFindings.some((finding) => finding.code === "token-drift" && finding.nodeId === "title" && finding.message.includes("fontSize")));
});

test("an explicitly transparent button uses its actual surrounding background for known contrast", () => {
  const document = fixture();
  document.pages["start"]!.nodes["submit"]!.presentation = { background: "transparent", color: "#ffffff" };
  const findings = evaluateUiPrototype(document).findings;
  assert.ok(findings.some((finding) => finding.code === "contrast-text" && finding.nodeId === "submit"));
  assert.ok(findings.some((finding) => finding.code === "contrast-control" && finding.nodeId === "submit"));
});

test("legacy artboards remain inspectable but cannot claim reflow or declared task coverage", () => {
  const document = fixture(); delete document.experience;
  document.pages["start"]!.nodes["root"]!.presentation = { background: "#ffffff", color: "#172033" };
  const report = evaluateUiPrototype(document);
  assert.equal(report.automatedStatus, "needs-review");
  assert.ok(report.findings.some((finding) => finding.code === "experience-unavailable"));
  assert.ok(report.findings.some((finding) => finding.code === "reflow-unverified"));
});

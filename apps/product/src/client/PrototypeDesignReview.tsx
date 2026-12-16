import { useMemo } from "react";
import { evaluateUiPrototype, resolveUiPresentation, type UiExperience, type UiPresentation } from "@societas/prototype-artifacts/light";
import { Check, ChevronRight, X } from "lucide-react";

import type { UiNode, UiPrototype } from "./model";
import type { UiNodeEditPayload } from "./workspace-state";
import { prototypeDocumentForContext } from "./product-adapter";
import { prototypePreviewHtml } from "./preview-html";
import { DeviceFramePicker } from "./DeviceFrame";
import "./prototype-design-review.css";

interface Props {
  prototype: UiPrototype;
  node?: UiNode;
  readOnly: boolean;
  onClose(): void;
  onPreview(): void;
  onSelect(pageId: string, nodeId?: string): void;
  onUpdateNode(fields: UiNodeEditPayload): void;
  onUpdateExperience(experience: UiExperience): void;
  onDeviceFrame?(deviceFrame: string | undefined): void;
}

const BRIEF_FALLBACKS = {
  audience: "Target users",
  primaryTask: "Complete the primary task",
  artDirection: "Clean and clear interface",
} as const;

function isSafeCssColorOrToken(value: string, experience?: UiExperience): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 256) return false;
  let candidate = trimmed;
  if (candidate.startsWith("token:")) {
    const key = candidate.slice(6);
    const resolved = experience?.tokens[key];
    if (experience === undefined || !Object.hasOwn(experience.tokens, key) || typeof resolved !== "string" || resolved.startsWith("token:")) {
      return false;
    }
    candidate = resolved;
  }
  return /^#(?:[a-f\d]{3}|[a-f\d]{4}|[a-f\d]{6}|[a-f\d]{8})$/iu.test(candidate)
    || /^(?:transparent|black|white|red|green|blue|gray|grey|yellow|orange|purple|navy|teal|pink|brown|cyan|magenta|lime|olive|silver|maroon|aqua|fuchsia)$/iu.test(candidate)
    || /^(?:rgba?|hsla?)\([\d.%,+\-\s/]+\)$/iu.test(candidate);
}

function formatSelectOptions(options: UiNode["options"]): string {
  if (options === undefined || options.length === 0) return "";
  return options.map((option) => option.value === option.label ? option.label : `${option.value}: ${option.label}`).join("\n");
}

function parseSelectOptions(raw: string): NonNullable<UiNode["options"]> {
  const seen = new Set<string>();
  const parsed = raw
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line, index) => {
      const separator = line.indexOf(":");
      const rawValue = separator >= 0 ? line.slice(0, separator).trim() : line;
      const rawLabel = separator >= 0 ? line.slice(separator + 1).trim() : line;
      const label = (rawLabel || rawValue || `Option ${index + 1}`).slice(0, 256);
      let value = (rawValue || label).slice(0, 256);
      if (seen.has(value)) value = `${value.slice(0, 240)}-${index + 1}`;
      seen.add(value);
      return { value, label };
    })
    .slice(0, 100);
  return parsed.length > 0 ? parsed : [{ value: "option-1", label: "Option 1" }];
}

export function PrototypeDesignReview({ prototype, node, readOnly, onClose, onPreview, onSelect, onUpdateNode, onUpdateExperience, onDeviceFrame }: Props) {
  const result = useMemo(() => {
    try {
      const document = prototypeDocumentForContext(prototype);
      if (document.kind !== "ui") throw new Error("Select an app prototype to review.");
      return { report: evaluateUiPrototype(document) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : "The prototype could not be checked." };
    }
  }, [prototype]);
  const experience = prototype.experience;
  const errors = result.report?.findings.filter((finding) => finding.severity === "error") ?? [];
  const observations = result.report?.findings.filter((finding) => finding.severity !== "error") ?? [];
  const presentation = useMemo(() => {
    try { return resolveUiPresentation(node?.presentation, experience); } catch { return {}; }
  }, [node?.presentation, experience]);
  const updateBrief = (key: "audience" | "primaryTask" | "artDirection", value: string) => {
    if (experience === undefined) return;
    const trimmed = value.trim().slice(0, 2000);
    const nextValue = trimmed || experience.brief[key].trim().slice(0, 2000) || BRIEF_FALLBACKS[key];
    if (nextValue !== experience.brief[key]) {
      onUpdateExperience({ ...experience, brief: { ...experience.brief, [key]: nextValue } });
    }
  };
  const updatePresentation = (patch: Partial<UiPresentation>, clearKeys: Array<keyof UiPresentation> = []) => {
    if (node === undefined) return;
    const next: UiPresentation = { ...node.presentation, ...patch };
    for (const key of clearKeys) delete next[key];
    onUpdateNode({
      presentation: next,
      ...(patch.background === undefined ? {} : { fill: patch.background }),
      ...(patch.color === undefined ? {} : { color: patch.color }),
      ...(patch.fontSize === undefined ? {} : { fontSize: patch.fontSize }),
    });
  };
  const exportHtml = () => {
    const url = URL.createObjectURL(new Blob([prototypePreviewHtml(prototype)], { type: "text/html;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${prototype.title.replaceAll(/[^\p{L}\p{N}._-]+/gu, "-").slice(0, 80) || "prototype"}.html`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
  };
  return <aside className="prototype-design-review" aria-label="Prototype design review">
    <header><div><small>Design review · Version {prototype.version}</small><h2>{prototype.title}</h2></div><button type="button" onClick={onClose} aria-label="Close design review"><X size={18} /></button></header>
    <div className="design-review-content">
      {onDeviceFrame === undefined || prototype.kind !== "mobile" ? null : <section><h3>iPhone frames</h3><DeviceFramePicker value={prototype.deviceFrame} disabled={readOnly || prototype.locked} onChange={onDeviceFrame} /><p>Replace the frame and screen size across all pages. Fixed artboard objects keep their positions; responsive layouts reflow in Preview.</p></section>}
      <section className="design-review-overview"><span>{experience?.platform ?? prototype.kind} · Browser simulation</span><h3>{experience?.layout === "responsive" ? "Responsive layout" : "Fixed artboard"}</h3><p>{experience?.layout === "responsive" ? "Preview reflows the layout at the available width. Check the actual rendering and interactions before accepting it." : "Fit-to-window scales the drawing. This prototype has no declared responsive layout."}</p><button type="button" className="design-review-primary" onClick={onPreview}>Open interactive preview<ChevronRight size={16} /></button></section>
      {experience === undefined ? <section><h3>Design brief</h3><p>This legacy prototype has no recorded design brief. Describe the user, task and platform in the assistant to generate an app with a brief.</p></section> : <>
        <section><h3>Design brief</h3><label>Audience<input key={`${prototype.id}:audience:${experience.brief.audience}`} defaultValue={experience.brief.audience} maxLength={2000} disabled={readOnly} onBlur={(event) => { if (event.target.value.trim() === "") event.target.value = experience.brief.audience || BRIEF_FALLBACKS.audience; updateBrief("audience", event.target.value); }} /></label><label>Primary task<textarea key={`${prototype.id}:task:${experience.brief.primaryTask}`} defaultValue={experience.brief.primaryTask} maxLength={2000} disabled={readOnly} rows={2} onBlur={(event) => { if (event.target.value.trim() === "") event.target.value = experience.brief.primaryTask || BRIEF_FALLBACKS.primaryTask; updateBrief("primaryTask", event.target.value); }} /></label><label>Visual direction<textarea key={`${prototype.id}:direction:${experience.brief.artDirection}`} defaultValue={experience.brief.artDirection} maxLength={2000} disabled={readOnly} rows={2} onBlur={(event) => { if (event.target.value.trim() === "") event.target.value = experience.brief.artDirection || BRIEF_FALLBACKS.artDirection; updateBrief("artDirection", event.target.value); }} /></label><details><summary>Original request and assumptions</summary><p>{experience.brief.originalPrompt}</p><ul>{experience.brief.assumptions.map((assumption, index) => <li key={index}>{assumption}</li>)}</ul></details></section>
        <section><h3>Required task flows</h3>{experience.flows.map((flow, index) => <button type="button" key={index} className="design-review-flow" onClick={() => onSelect(flow.entryPageId)}><span><strong>{flow.name}</strong><small>{prototype.pages.find((page) => page.id === flow.entryPageId)?.name} → {prototype.pages.find((page) => page.id === flow.completionPageId)?.name}</small></span><ChevronRight size={16} /></button>)}<details><summary>Design variables · {Object.keys(experience.tokens).length}</summary><dl className="design-review-tokens">{Object.entries(experience.tokens).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{String(value)}</dd></div>)}</dl><p>{experience.designSystemRevisionId === undefined ? "Generated variables are stored with this prototype." : "Includes a pinned project design-system reference."}</p></details></section>
      </>}
      <section><h3>Automated checks</h3>{result.error !== undefined ? <p role="alert">{result.error}</p> : <><p className={errors.length === 0 ? "design-review-clear" : "design-review-errors"}>{errors.length === 0 ? <><Check size={16} />No errors in the checked rules</> : `${errors.length} issue${errors.length === 1 ? "" : "s"} to resolve`}</p>{errors.map((finding, index) => <button className="design-review-finding" type="button" key={index} disabled={finding.pageId === undefined} onClick={() => finding.pageId !== undefined && onSelect(finding.pageId, finding.nodeId)}>{finding.message}</button>)}{observations.length === 0 ? null : <details><summary>{observations.length} observation{observations.length === 1 ? "" : "s"}</summary><ul>{observations.map((finding, index) => <li key={index}>{finding.message}</li>)}</ul></details>}<p>Rendered layout, keyboard behavior and visual acceptance still require review. These checks do not certify WCAG AA compliance.</p></>}</section>
      <section><h3>Selected object</h3>{node === undefined ? <p>Select a text, button, container or field on the canvas to edit its properties.</p> : <div className="design-node-properties" key={`${prototype.id}:${node.id}`}><small>{node.controlType ?? node.kind}</small>
        {node.kind === "text" || node.kind === "component" ? <label>{node.controlType === "input" ? "Placeholder" : "Text"}<textarea value={node.text ?? node.label} maxLength={1024} disabled={readOnly} rows={2} onChange={(event) => onUpdateNode({ text: event.target.value })} onBlur={(event) => { if (event.target.value.trim() === "") onUpdateNode({ text: node.label || (node.controlType === "input" ? "Input" : node.controlType === "button" ? "Button" : "Text") }); }} /></label> : null}
        {node.controlType !== "input" ? null : <>
          <label>Field label<input value={node.inputLabel ?? ""} maxLength={2000} disabled={readOnly} onChange={(event) => onUpdateNode({ inputLabel: event.target.value === "" ? undefined : event.target.value })} /></label>
          <label>Help text<input value={node.helpText ?? ""} maxLength={2000} disabled={readOnly} placeholder="Optional guidance" onChange={(event) => onUpdateNode({ helpText: event.target.value.trim() === "" ? undefined : event.target.value })} /></label>
          <label>Input type<select value={node.inputType ?? "text"} disabled={readOnly} onChange={(event) => {
            const nextType = event.target.value as NonNullable<UiNode["inputType"]>;
            onUpdateNode({
              inputType: nextType,
              ...(nextType === "select" && (node.options === undefined || node.options.length === 0)
                ? { options: [{ value: "option-1", label: "Option 1" }] }
                : {}),
            });
          }}>{["text", "email", "tel", "date", "number", "search", "select"].map((type) => <option value={type} key={type}>{type}</option>)}</select></label>
          {node.inputType !== "select" ? null : <label>Select options<textarea defaultValue={formatSelectOptions(node.options)} key={`${node.id}:options:${formatSelectOptions(node.options)}`} rows={3} disabled={readOnly} placeholder={"value: Label\noption-2: Second option"} onBlur={(event) => onUpdateNode({ options: parseSelectOptions(event.target.value) })} /></label>}
          <label className="design-review-checkbox"><input type="checkbox" checked={node.required ?? false} disabled={readOnly} onChange={(event) => onUpdateNode({ required: event.target.checked })} />Required field</label>
        </>}
        <div className="design-node-style-grid">
          {node.kind === "image" ? null : <label>Text color<input defaultValue={node.presentation?.color ?? node.color} key={`${node.id}:color:${node.presentation?.color ?? node.color}`} maxLength={256} disabled={readOnly} placeholder="#1f2933 or token:ink" onBlur={(event) => {
            const next = event.target.value.trim();
            if (next === "") { event.target.value = node.presentation?.color ?? node.color; return; }
            if (isSafeCssColorOrToken(next, experience)) updatePresentation({ color: next });
            else event.target.value = node.presentation?.color ?? node.color;
          }} /></label>}
          <label>Background<input defaultValue={node.presentation?.background ?? node.fill} key={`${node.id}:bg:${node.presentation?.background ?? node.fill}`} maxLength={256} disabled={readOnly} placeholder="#ffffff or transparent" onBlur={(event) => {
            const next = event.target.value.trim();
            if (next === "") { event.target.value = node.presentation?.background ?? node.fill; return; }
            if (isSafeCssColorOrToken(next, experience)) updatePresentation({ background: next });
            else event.target.value = node.presentation?.background ?? node.fill;
          }} /></label>
          {node.kind === "text" || node.kind === "component" ? <label>Font size<input type="number" min={12} max={80} value={presentation.fontSize ?? node.fontSize ?? 16} disabled={readOnly} onChange={(event) => { const size = event.target.valueAsNumber; if (Number.isFinite(size) && size >= 12 && size <= 80) updatePresentation({ fontSize: size }); }} /></label> : null}
          {node.kind === "text" || node.kind === "component" ? <label>Font weight<select value={String(node.presentation?.fontWeight ?? presentation.fontWeight ?? "")} disabled={readOnly} onChange={(event) => {
            const raw = event.target.value;
            if (raw === "") updatePresentation({}, ["fontWeight"]);
            else updatePresentation({ fontWeight: Number(raw) });
          }}><option value="">Default</option><option value="400">Regular (400)</option><option value="500">Medium (500)</option><option value="600">Semibold (600)</option><option value="700">Bold (700)</option></select></label> : null}
          {node.kind === "image" ? null : <label>Alignment<select value={node.presentation?.align ?? presentation.align ?? ""} disabled={readOnly} onChange={(event) => {
            const raw = event.target.value;
            if (raw === "") updatePresentation({}, ["align"]);
            else if (raw === "left" || raw === "center" || raw === "right") updatePresentation({ align: raw });
          }}><option value="">Default</option><option value="left">Left</option><option value="center">Center</option><option value="right">Right</option></select></label>}
        </div>
        {node.controlType !== "button" ? null : node.action?.type === "submit" ? <label>Success page<select value={node.action.successPageId} disabled={readOnly} onChange={(event) => { if (node.action?.type === "submit") onUpdateNode({ action: { ...node.action, successPageId: event.target.value } }); }}>{prototype.pages.map((page) => <option key={page.id} value={page.id}>{page.name}</option>)}</select></label> : node.action !== undefined ? <p>Local action: {node.action.type}. Use the assistant to revise the interaction.</p> : <label>Navigate to<select value={node.targetPageId ?? ""} disabled={readOnly} onChange={(event) => onUpdateNode({ targetPageId: event.target.value || undefined })}><option value="">No interaction</option>{prototype.pages.filter((page) => !page.nodes.some((item) => item.id === node.id)).map((page) => <option key={page.id} value={page.id}>{page.name}</option>)}</select></label>}
      </div>}</section>
      <section><h3>Export this version</h3><button type="button" className="design-review-primary" disabled={result.error !== undefined} onClick={exportHtml}>Download interactive HTML</button><p>{prototype.artifactRevisionId?.startsWith("development:") ? "This browser session is local. Download the HTML to retain the current design and interactions." : "The download includes the current editable design's local interactions and design variables."}</p></section>
      <section><h3>Review standards</h3><p><a href="https://www.w3.org/TR/WCAG22/" target="_blank" rel="noreferrer">WCAG 2.2</a> · <a href="https://www.w3.org/WAI/ARIA/apg/" target="_blank" rel="noreferrer">ARIA APG</a> · <a href="https://developer.apple.com/design/human-interface-guidelines/" target="_blank" rel="noreferrer">Apple HIG</a> · <a href="https://developer.android.com/develop/ui/compose/layouts/adaptive" target="_blank" rel="noreferrer">Android adaptive UI</a></p></section>
    </div>
  </aside>;
}

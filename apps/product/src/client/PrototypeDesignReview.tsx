import { useMemo } from "react";
import { evaluateUiPrototype, resolveUiPresentation, type UiExperience } from "@societas/prototype-artifacts/light";
import { Check, ChevronRight, X } from "lucide-react";

import type { UiNode, UiNodeEdit, UiPrototype } from "./model";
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
  onUpdateNode(fields: UiNodeEdit): void;
  onUpdateExperience(experience: UiExperience): void;
  onDeviceFrame?(deviceFrame: string | undefined): void;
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
    if (experience !== undefined && value.trim() !== "") onUpdateExperience({ ...experience, brief: { ...experience.brief, [key]: value.trim() } });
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
      {onDeviceFrame === undefined ? null : <section><h3>iPhone frames</h3><DeviceFramePicker value={prototype.deviceFrame} disabled={readOnly || prototype.locked} onChange={onDeviceFrame} /><p>Replace the frame and screen size across all pages. Fixed artboard objects keep their positions; responsive layouts reflow in Preview.</p></section>}
      <section className="design-review-overview"><span>{experience?.platform ?? prototype.kind} · Browser simulation</span><h3>{experience?.layout === "responsive" ? "Responsive layout" : "Fixed artboard"}</h3><p>{experience?.layout === "responsive" ? "Preview reflows the layout at the available width. Check the actual rendering and interactions before accepting it." : "Fit-to-window scales the drawing. This prototype has no declared responsive layout."}</p><button type="button" className="design-review-primary" onClick={onPreview}>Open interactive preview<ChevronRight size={16} /></button></section>
      {experience === undefined ? <section><h3>Design brief</h3><p>This legacy prototype has no recorded design brief. Describe the user, task and platform in the assistant to generate an app with a brief.</p></section> : <>
        <section><h3>Design brief</h3><label>Audience<input key={`${prototype.id}:audience:${experience.brief.audience}`} defaultValue={experience.brief.audience} disabled={readOnly} onBlur={(event) => updateBrief("audience", event.target.value)} /></label><label>Primary task<textarea key={`${prototype.id}:task:${experience.brief.primaryTask}`} defaultValue={experience.brief.primaryTask} disabled={readOnly} rows={2} onBlur={(event) => updateBrief("primaryTask", event.target.value)} /></label><label>Visual direction<textarea key={`${prototype.id}:direction:${experience.brief.artDirection}`} defaultValue={experience.brief.artDirection} disabled={readOnly} rows={2} onBlur={(event) => updateBrief("artDirection", event.target.value)} /></label><details><summary>Original request and assumptions</summary><p>{experience.brief.originalPrompt}</p><ul>{experience.brief.assumptions.map((assumption, index) => <li key={index}>{assumption}</li>)}</ul></details></section>
        <section><h3>Required task flows</h3>{experience.flows.map((flow, index) => <button type="button" key={index} className="design-review-flow" onClick={() => onSelect(flow.entryPageId)}><span><strong>{flow.name}</strong><small>{prototype.pages.find((page) => page.id === flow.entryPageId)?.name} → {prototype.pages.find((page) => page.id === flow.completionPageId)?.name}</small></span><ChevronRight size={16} /></button>)}<details><summary>Design variables · {Object.keys(experience.tokens).length}</summary><dl className="design-review-tokens">{Object.entries(experience.tokens).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{String(value)}</dd></div>)}</dl><p>{experience.designSystemRevisionId === undefined ? "Generated variables are stored with this prototype." : "Includes a pinned project design-system reference."}</p></details></section>
      </>}
      <section><h3>Automated checks</h3>{result.error !== undefined ? <p role="alert">{result.error}</p> : <><p className={errors.length === 0 ? "design-review-clear" : "design-review-errors"}>{errors.length === 0 ? <><Check size={16} />No errors in the checked rules</> : `${errors.length} issue${errors.length === 1 ? "" : "s"} to resolve`}</p>{errors.map((finding, index) => <button className="design-review-finding" type="button" key={index} disabled={finding.pageId === undefined} onClick={() => finding.pageId !== undefined && onSelect(finding.pageId, finding.nodeId)}>{finding.message}</button>)}{observations.length === 0 ? null : <details><summary>{observations.length} observation{observations.length === 1 ? "" : "s"}</summary><ul>{observations.map((finding, index) => <li key={index}>{finding.message}</li>)}</ul></details>}<p>Rendered layout, keyboard behavior and visual acceptance still require review. These checks do not certify WCAG AA compliance.</p></>}</section>
      <section><h3>Selected object</h3>{node === undefined ? <p>Select a text, button or field on the canvas to edit its properties.</p> : <div className="design-node-properties" key={`${prototype.id}:${node.id}`}><small>{node.controlType ?? node.kind}</small>{node.kind === "text" || node.kind === "component" ? <label>{node.controlType === "input" ? "Placeholder" : "Text"}<textarea value={node.text ?? node.label} disabled={readOnly} rows={2} onChange={(event) => onUpdateNode({ text: event.target.value })} /></label> : null}
        {node.controlType !== "input" ? null : <><label>Field label<input value={node.inputLabel ?? ""} disabled={readOnly} onChange={(event) => onUpdateNode({ inputLabel: event.target.value })} /></label><label>Input type<select value={node.inputType ?? "text"} disabled={readOnly || node.inputType === "select"} onChange={(event) => onUpdateNode({ inputType: event.target.value as UiNode["inputType"] })}>{["text", "email", "tel", "date", "number", "search", "select"].map((type) => <option value={type} key={type} disabled={type === "select" && node.inputType !== "select"}>{type}</option>)}</select></label><label className="design-review-checkbox"><input type="checkbox" checked={node.required ?? false} disabled={readOnly} onChange={(event) => onUpdateNode({ required: event.target.checked })} />Required field</label></>}
        {node.kind === "text" || node.kind === "component" ? <label>Font size<input type="number" min={12} max={80} value={presentation.fontSize ?? node.fontSize ?? 16} disabled={readOnly} onChange={(event) => { const size = event.target.valueAsNumber; if (Number.isFinite(size) && size >= 12 && size <= 80) onUpdateNode({ fontSize: size }); }} /></label> : null}
        {node.controlType !== "button" ? null : node.action?.type === "submit" ? <label>Success page<select value={node.action.successPageId} disabled={readOnly} onChange={(event) => { if (node.action?.type === "submit") onUpdateNode({ action: { ...node.action, successPageId: event.target.value } }); }}>{prototype.pages.map((page) => <option key={page.id} value={page.id}>{page.name}</option>)}</select></label> : node.action !== undefined ? <p>Local action: {node.action.type}. Use the assistant to revise the interaction.</p> : <label>Navigate to<select value={node.targetPageId ?? ""} disabled={readOnly} onChange={(event) => onUpdateNode({ targetPageId: event.target.value || undefined })}><option value="">No interaction</option>{prototype.pages.filter((page) => !page.nodes.some((item) => item.id === node.id)).map((page) => <option key={page.id} value={page.id}>{page.name}</option>)}</select></label>}
      </div>}</section>
      <section><h3>Export this version</h3><button type="button" className="design-review-primary" disabled={result.error !== undefined} onClick={exportHtml}>Download interactive HTML</button><p>{prototype.artifactRevisionId?.startsWith("development:") ? "This browser session is local. Download the HTML to retain the current design and interactions." : "The download includes the current editable design's local interactions and design variables."}</p></section>
      <section><h3>Review standards</h3><p><a href="https://www.w3.org/TR/WCAG22/" target="_blank" rel="noreferrer">WCAG 2.2</a> · <a href="https://www.w3.org/WAI/ARIA/apg/" target="_blank" rel="noreferrer">ARIA APG</a> · <a href="https://developer.apple.com/design/human-interface-guidelines/" target="_blank" rel="noreferrer">Apple HIG</a> · <a href="https://developer.android.com/develop/ui/compose/layouts/adaptive" target="_blank" rel="noreferrer">Android adaptive UI</a></p></section>
    </div>
  </aside>;
}

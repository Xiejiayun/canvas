import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ChevronDown, ChevronUp, Code2, Download, Eye, EyeOff, Play, Save } from "lucide-react";
import type { UiPrototype, Size } from "./model";
import { GeneratedSourceFiles, downloadGeneratedSourceFile } from "./GeneratedSourceFiles";
import { prototypePreviewHtml } from "./preview-html";
import { prototypeDocumentForContext } from "./product-adapter";
import { downloadHtmlSourceZip } from "./html-source-export";
import { HtmlContentEditor } from "./HtmlContentEditor";
import { HtmlAppFrame } from "./HtmlAppFrame";
import { htmlDesignPagePath, htmlDesignPreviewDocument } from "./html-design-pages";
import { DeviceFramePicker } from "./DeviceFrame";
import { HtmlAppEditingContext } from "./html-app-editing";
import { CanvasFocusMark } from "./CanvasBrandIcon";
import "./prototype-design-review.css";
import "./html-app.css";

interface Props {
  prototype: UiPrototype & { html: NonNullable<UiPrototype["html"]> };
  readOnly: boolean;
  saveStatus: "saving" | "saved" | "error" | "local";
  projectId?: string;
  visible?: boolean;
  navigationBlocked?: boolean;
  onDirtyChange?(dirty: boolean): void;
  onAskCanvas?(): void;
  onClose(): void;
  onPreview(): void;
  onSave(html: NonNullable<UiPrototype["html"]>): void;
  onResize(viewport: Size): void;
  onDeviceFrame?(deviceFrame: string | undefined): void;
}

export function HtmlAppEditor({ prototype, readOnly, saveStatus, projectId, visible = true, navigationBlocked = false, initialMode = "content", onDirtyChange, onAskCanvas, onClose, onPreview, onSave, onResize, onDeviceFrame }: Props & { initialMode?: "content" | "source" | "settings" }) {
  const editing = useContext(HtmlAppEditingContext);
  const inline = editing?.prototypeId === prototype.id;
  const [controlsCollapsed, setControlsCollapsed] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const changedContent = useRef(new Map<string, Set<string>>());
  const [edit, setEdit] = useState<{ html: NonNullable<UiPrototype["html"]>; base: string; contentOnly: boolean }>();
  const activePagePath = inline ? editing?.content?.pagePath ?? prototype.html.entrypoint : htmlDesignPagePath(prototype.html, prototype.activePageId);
  const [sourceSelection, setSourceSelection] = useState({ page: activePagePath, path: activePagePath });
  const selectedPath = sourceSelection.page === activePagePath ? sourceSelection.path : activePagePath;
  const setSelectedPath = (path: string) => setSourceSelection({ page: activePagePath, path });
  const [mode, setMode] = useState<"content" | "source" | "settings">(initialMode);
  const [resetVersion, setResetVersion] = useState(0);
  const editor = useRef<HTMLElement>(null);
  const [error, setError] = useState<string>();
  const draft = edit?.html ?? prototype.html;
  const canonical = useMemo(() => JSON.stringify(prototype.html), [prototype.html]);
  const setDraft = (html: NonNullable<UiPrototype["html"]>, contentOnly = false) => {
    setEdit({ html, base: edit?.base ?? canonical, contentOnly: contentOnly && edit?.contentOnly !== false });
  };
  const file = draft.files.find((item) => item.path === selectedPath) ?? draft.files[0]!;
  const draftSerialized = useMemo(() => draft === prototype.html ? canonical : JSON.stringify(draft), [canonical, draft, prototype.html]);
  const dirty = draftSerialized !== canonical;
  // Pending actions must see committed editor changes before they resume.
  useLayoutEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => {
    const element = editor.current;
    if (!visible || element === null) return;
    const previousFocus = document.activeElement;
    element.querySelector<HTMLButtonElement>("button")?.focus();
    return () => {
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected && (element.contains(document.activeElement) || document.activeElement === document.body)) previousFocus.focus();
    };
  }, [visible]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  const sourceChanged = edit !== undefined && edit.base !== canonical && dirty;
  const viewport = prototype.defaultViewport ?? { width: 1440, height: 900 };
  const exportBase = projectId === undefined || prototype.artifactRevisionId === undefined || prototype.artifactRevisionId.startsWith("development:") ? undefined
    : `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(prototype.artifactId)}/revisions/${encodeURIComponent(prototype.artifactRevisionId)}`;
  const save = () => {
    if (readOnly || sourceChanged) return;
    const invalid = editor.current?.querySelector<HTMLInputElement>("input:invalid");
    if (invalid) { invalid.reportValidity(); return; }
    try {
      // Preparation also checks local dependencies before committing the source revision.
      prototypePreviewHtml({ ...prototype, html: draft });
      setError(undefined);
      if (inline && edit?.contentOnly) { editing.preserveSource(draft); editing.send({ type: "canvas-html-content-commit" }); }
      onSave(structuredClone(draft));
      changedContent.current.clear();
      setEdit(undefined);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The App source could not be saved."); }
  };
  const reset = () => {
    for (const [pagePath, ids] of changedContent.current) {
      editing?.send({ type: "canvas-html-content-reset", pagePath, ids: [...ids] });
    }
    changedContent.current.clear();
    setEdit(undefined); setSelectedPath(activePagePath); setError(undefined); setResetVersion(version => version + 1);
  };
  const inlinePreview = useMemo(() => {
    if (!inline || !showPreview) return undefined;
    try {
      const document = prototypeDocumentForContext({ ...prototype, html: draft });
      if (document.kind !== "html") throw new Error("Expected an HTML App.");
      return { document: htmlDesignPreviewDocument(document, activePagePath) };
    } catch (cause) {
      return { error: cause instanceof Error ? cause.message : "The App preview could not be prepared." };
    }
  }, [activePagePath, draft, inline, prototype, showPreview]);
  const commitViewportDimension = (dimension: "width" | "height", inputElement: HTMLInputElement) => {
    const raw = inputElement.value.trim();
    if (raw === "") {
      inputElement.value = String(viewport[dimension]);
      inputElement.setCustomValidity("");
      return;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      inputElement.reportValidity();
      inputElement.value = String(viewport[dimension]);
      inputElement.setCustomValidity("");
      return;
    }
    const rounded = Math.round(parsed);
    if (rounded < 240 || rounded > 4096) {
      inputElement.reportValidity();
      const clamped = Math.max(240, Math.min(4096, rounded));
      inputElement.value = String(clamped);
      inputElement.setCustomValidity("");
      if (clamped !== viewport[dimension]) onResize({ ...viewport, [dimension]: clamped });
      return;
    }
    inputElement.value = String(rounded);
    inputElement.setCustomValidity("");
    if (rounded !== viewport[dimension]) onResize({ ...viewport, [dimension]: rounded });
  };
  const downloadHtml = () => {
    try { downloadGeneratedSourceFile({ path: `${prototype.title.replaceAll(/[^\p{L}\p{N}._-]+/gu, "-").slice(0, 80) || "app"}.html`, content: prototypePreviewHtml(prototype) }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "The App could not be exported."); }
  };
  const downloadZip = () => {
    try {
      const document = prototypeDocumentForContext(prototype);
      if (document.kind === "html") downloadHtmlSourceZip(document);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The source could not be exported."); }
  };
  const close = () => { if (dirty) setError("Save changes or reset edits before closing the editor."); else onClose(); };
  return <section ref={editor} className={`prototype-design-review html-app-editor html-app-${mode}-mode${inline && showPreview ? " html-app-inline-preview-open" : ""}`} aria-label="App editor" data-collapsed={inline && controlsCollapsed || undefined} data-inline-preview={inline && showPreview || undefined} onKeyDown={(event) => { event.stopPropagation(); if (event.key === "Escape") { event.preventDefault(); close(); } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" && onAskCanvas !== undefined) { event.preventDefault(); onAskCanvas(); } }}>
    <header>
      <button type="button" className="html-app-back-action" onClick={close} aria-label="Close App editor" title="Back to canvas"><ArrowLeft size={18} /><span>Back to canvas</span></button>
      <div className="html-app-editor-title"><small>HTML App · Version {prototype.version}</small><h2>Edit {prototype.title}</h2></div>
      <div className="html-app-header-actions">
        {onAskCanvas === undefined ? null : <button type="button" className="html-app-assistant-action" aria-label="Ask Canvas" title="Ask Canvas" onClick={onAskCanvas}><CanvasFocusMark size={18} /><span>Ask Canvas</span></button>}
        {inline ? <button type="button" className="html-app-preview-action" aria-label={showPreview ? "Hide embedded preview" : "Show embedded preview"} aria-pressed={showPreview} title={showPreview ? "Hide preview" : "Preview"} onClick={() => setShowPreview(value => !value)}>{showPreview ? <EyeOff size={15} /> : <Eye size={15} />}<span>Preview</span></button> : <button type="button" className="html-app-preview-action" aria-label="Open interactive preview" title="Preview" onClick={onPreview}><Play size={15} /><span>Preview</span></button>}
        {inline ? <button type="button" className="html-app-collapse-action" aria-label={controlsCollapsed ? "Show editing controls" : "Hide editing controls"} onClick={() => setControlsCollapsed(value => !value)}>{controlsCollapsed ? <ChevronUp size={18} /> : <ChevronDown size={18} />}</button> : null}
      </div>
    </header>
    <div className="html-app-editor-tabs" role="group" aria-label="Editing mode"><div className="html-app-editor-tabs-track">{(["content", "source", "settings"] as const).map((value) => <button key={value} type="button" aria-pressed={mode === value} onClick={() => setMode(value)}>{value === "content" ? "Content" : value === "source" ? "Source" : "Settings"}</button>)}</div></div>
    <div className={`design-review-content${inline && showPreview ? " html-app-with-embedded-preview" : ""}`}>
      {inline && showPreview ? <aside className="html-app-embedded-preview" aria-label="Embedded App preview">
        {inlinePreview?.document !== undefined ? <HtmlAppFrame document={inlinePreview.document} title={`${prototype.title} embedded preview`} /> : <p role="alert">{inlinePreview?.error}</p>}
      </aside> : null}
      {inline && showPreview ? <div className="html-app-editor-pane">
        {inline && mode === "content" && edit?.contentOnly === false ? <p role="status">Save or reset source changes before editing content in the App.</p> : null}
        {mode === "content" ? <HtmlContentEditor key={`${resetVersion}:${activePagePath}`} prototype={prototype} html={draft} inline={inline} readOnly={readOnly || sourceChanged || (inline && edit?.contentOnly === false)} onContentChange={(path, id) => { const ids = changedContent.current.get(path) ?? new Set<string>(); ids.add(id); changedContent.current.set(path, ids); }} onChange={html => setDraft(html, true)} /> : null}
        {mode === "source" ? <section className="html-app-source"><div className="html-app-source-heading"><h3><Code2 size={15} />Source files</h3><p>Edit HTML, CSS and JavaScript. Save to update the Canvas and preview.</p></div><div className="html-app-source-selectors"><label>Entry page<select aria-label="App entrypoint" value={draft.entrypoint} disabled={readOnly} onChange={(event) => { setDraft({ ...draft, entrypoint: event.target.value }); setSelectedPath(event.target.value); }}>{draft.files.filter((item) => /\.html?$/iu.test(item.path)).map((item) => <option value={item.path} key={item.path}>{item.path}</option>)}</select></label><label>File<select aria-label="App source file" value={file.path} onChange={(event) => setSelectedPath(event.target.value)}>{draft.files.map((item) => <option value={item.path} key={item.path}>{item.path}</option>)}</select></label></div><textarea className="html-app-code" aria-label={`Source for ${file.path}`} value={file.content} readOnly={readOnly} spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(event) => { const content = event.target.value; setDraft({ ...draft, files: draft.files.map((item) => item.path === file.path ? { ...item, content } : item) }); }} /></section> : null}
        {mode === "settings" ? <div className="html-app-settings">
          {onDeviceFrame === undefined || prototype.kind !== "mobile" ? null : <section><h3>iPhone frames</h3><DeviceFramePicker value={prototype.deviceFrame} disabled={readOnly || prototype.locked} onChange={onDeviceFrame} /><p>Choose a model to replace the frame and screen size across this App. Page content stays editable.</p></section>}
          <section><h3>Canvas viewport</h3><div className="html-app-viewport-presets"><button type="button" disabled={readOnly} onClick={() => onResize({ width: 1440, height: 900 })}>Desktop</button><button type="button" disabled={readOnly} onClick={() => onResize({ width: 390, height: 844 })}>Mobile</button></div><div className="html-app-viewport-size">{(["width", "height"] as const).map((dimension) => <label key={`${dimension}:${viewport[dimension]}:${resetVersion}`}>{dimension === "width" ? "Width" : "Height"}<input type="number" min={240} max={4096} step={1} defaultValue={viewport[dimension]} disabled={readOnly} aria-label={`App viewport ${dimension}`} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } }} onBlur={(event) => commitViewportDimension(dimension, event.currentTarget)} /></label>)}</div></section>
          <section><h3>Export this version</h3><button type="button" className="design-review-primary" disabled={dirty || saveStatus === "saving" || saveStatus === "error"} onClick={downloadHtml}><Download size={15} />Download interactive HTML</button>{exportBase === undefined ? <button type="button" className="html-app-source-zip" disabled={dirty || saveStatus === "saving" || saveStatus === "error"} onClick={downloadZip}><Download size={15} />Download source ZIP</button> : dirty || saveStatus === "saving" || saveStatus === "error" ? null : <a className="html-app-source-zip" href={`${exportBase}/export.zip`} download><Download size={15} />Download source ZIP</a>}<p>Downloads use the current saved source and include the App’s styling and local interactions.</p></section>
          <GeneratedSourceFiles files={prototype.sourceFiles} title="Additional generated files" />
        </div> : null}
      </div> : <>
        {inline && mode === "content" && edit?.contentOnly === false ? <p role="status">Save or reset source changes before editing content in the App.</p> : null}
        {mode === "content" ? <HtmlContentEditor key={`${resetVersion}:${activePagePath}`} prototype={prototype} html={draft} inline={inline} readOnly={readOnly || sourceChanged || (inline && edit?.contentOnly === false)} onContentChange={(path, id) => { const ids = changedContent.current.get(path) ?? new Set<string>(); ids.add(id); changedContent.current.set(path, ids); }} onChange={html => setDraft(html, true)} /> : null}
        {mode === "source" ? <section className="html-app-source"><div className="html-app-source-heading"><h3><Code2 size={15} />Source files</h3><p>Edit HTML, CSS and JavaScript. Save to update the Canvas and preview.</p></div><div className="html-app-source-selectors"><label>Entry page<select aria-label="App entrypoint" value={draft.entrypoint} disabled={readOnly} onChange={(event) => { setDraft({ ...draft, entrypoint: event.target.value }); setSelectedPath(event.target.value); }}>{draft.files.filter((item) => /\.html?$/iu.test(item.path)).map((item) => <option value={item.path} key={item.path}>{item.path}</option>)}</select></label><label>File<select aria-label="App source file" value={file.path} onChange={(event) => setSelectedPath(event.target.value)}>{draft.files.map((item) => <option value={item.path} key={item.path}>{item.path}</option>)}</select></label></div><textarea className="html-app-code" aria-label={`Source for ${file.path}`} value={file.content} readOnly={readOnly} spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(event) => { const content = event.target.value; setDraft({ ...draft, files: draft.files.map((item) => item.path === file.path ? { ...item, content } : item) }); }} /></section> : null}
        {mode === "settings" ? <div className="html-app-settings">
          {onDeviceFrame === undefined || prototype.kind !== "mobile" ? null : <section><h3>iPhone frames</h3><DeviceFramePicker value={prototype.deviceFrame} disabled={readOnly || prototype.locked} onChange={onDeviceFrame} /><p>Choose a model to replace the frame and screen size across this App. Page content stays editable.</p></section>}
          <section><h3>Canvas viewport</h3><div className="html-app-viewport-presets"><button type="button" disabled={readOnly} onClick={() => onResize({ width: 1440, height: 900 })}>Desktop</button><button type="button" disabled={readOnly} onClick={() => onResize({ width: 390, height: 844 })}>Mobile</button></div><div className="html-app-viewport-size">{(["width", "height"] as const).map((dimension) => <label key={`${dimension}:${viewport[dimension]}:${resetVersion}`}>{dimension === "width" ? "Width" : "Height"}<input type="number" min={240} max={4096} step={1} defaultValue={viewport[dimension]} disabled={readOnly} aria-label={`App viewport ${dimension}`} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } }} onBlur={(event) => commitViewportDimension(dimension, event.currentTarget)} /></label>)}</div></section>
          <section><h3>Export this version</h3><button type="button" className="design-review-primary" disabled={dirty || saveStatus === "saving" || saveStatus === "error"} onClick={downloadHtml}><Download size={15} />Download interactive HTML</button>{exportBase === undefined ? <button type="button" className="html-app-source-zip" disabled={dirty || saveStatus === "saving" || saveStatus === "error"} onClick={downloadZip}><Download size={15} />Download source ZIP</button> : dirty || saveStatus === "saving" || saveStatus === "error" ? null : <a className="html-app-source-zip" href={`${exportBase}/export.zip`} download><Download size={15} />Download source ZIP</a>}<p>Downloads use the current saved source and include the App’s styling and local interactions.</p></section>
          <GeneratedSourceFiles files={prototype.sourceFiles} title="Additional generated files" />
        </div> : null}
      </>}
    </div>
    <footer className="html-app-save"><div className="html-app-save-status"><p role="status">{dirty ? `Unsaved ${mode === "source" ? "source" : "content"} changes` : saveStatus === "saving" ? "Saving App changes…" : saveStatus === "error" ? "Save failed. Your changes remain on this Canvas; retry Save changes." : saveStatus === "local" ? "Saved in this local workspace" : mode === "source" ? "App source saved" : "App changes saved"}</p>{sourceChanged ? <p role="alert">This App changed while you were editing. Copy any changes you want to retain, then reset edits to load the latest version.</p> : null}{error === undefined && !(navigationBlocked && dirty) ? null : <p role="alert">{navigationBlocked && dirty ? "Save changes or reset edits before leaving this workspace." : error}</p>}</div><div className="html-app-source-actions"><button type="button" disabled={!dirty} onClick={reset}>Reset edits</button><button type="button" className="design-review-primary" disabled={readOnly || sourceChanged || (!dirty && saveStatus !== "error")} onClick={save}><Save size={15} />{mode === "source" ? "Save source" : "Save changes"}</button></div></footer>
  </section>;
}

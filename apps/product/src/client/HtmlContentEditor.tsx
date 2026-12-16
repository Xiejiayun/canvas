import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { DevicePreviewStage } from "./DeviceFrame";
import { getHtmlContentTargets, renderHtmlContentEditorHtml, updateHtmlContent, type HtmlContentTarget, type HtmlLiveComputedStyle } from "@societas/prototype-artifacts";
import type { UiPrototype } from "./model";
import { prototypeDocumentForContext } from "./product-adapter";
import { htmlDesignPagePath } from "./html-design-pages";
import { HtmlAppEditingContext } from "./html-app-editing";

type HtmlSource = NonNullable<UiPrototype["html"]>;

const SEMANTIC_BOLD_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "strong", "b", "th"]);

function isBoldWeight(weight: string | undefined): boolean {
  if (!weight) return false;
  const trimmed = weight.trim().toLowerCase();
  if (trimmed === "bold" || trimmed === "bolder") return true;
  const numeric = Number(trimmed);
  return Number.isFinite(numeric) && numeric >= 600;
}

function StyleField({ label, value, placeholder, readOnly, numeric = false, onChange }: { label: string; value: string; placeholder: string; readOnly: boolean; numeric?: boolean; onChange(value: string): boolean }) {
  const [edit, setEdit] = useState<{ base: string; value: string }>();
  const current = edit?.base === value ? edit.value : value;
  return <input aria-label={label} type={numeric ? "number" : "text"} min={numeric ? 1 : undefined} max={numeric ? 512 : undefined} step={numeric ? "any" : undefined} placeholder={placeholder} value={current} readOnly={readOnly} onChange={(event) => { const next = event.target.value; setEdit({ base: value, value: next }); event.target.setCustomValidity(onChange(next) ? "" : "Enter a supported value or clear this field to use the page style."); }} />;
}

export function HtmlContentEditor({ prototype, html, readOnly, onChange, inline = false, onContentChange }: {
  prototype: UiPrototype;
  html: HtmlSource;
  readOnly: boolean;
  onChange(html: HtmlSource): void;
  inline?: boolean;
  onContentChange?(pagePath: string, id: string): void;
}) {
  const editing = useContext(HtmlAppEditingContext);
  const live = inline && editing?.prototypeId === prototype.id ? editing : undefined;
  const [pagePath, setPagePath] = useState(htmlDesignPagePath(html, prototype.activePageId));
  const [selection, setSelection] = useState<string>();
  const [error, setError] = useState<string>();
  const frame = useRef<HTMLIFrameElement>(null);
  const pages = useMemo(() => html.files.filter((file) => /\.html?$/iu.test(file.path)), [html.files]);
  const currentPage = live?.content?.pagePath ?? pagePath;
  const file = useMemo(() => pages.find((item) => item.path === currentPage) ?? pages[0], [pages, currentPage]);
  const selectedId = inline ? live?.content?.selectedId : selection;
  const targets = useMemo(() => {
    const content = file?.content ?? "";
    const liveIds = live?.content?.ids;
    const parsed = getHtmlContentTargets(content, selectedId);
    return inline ? parsed.filter((item) => liveIds?.includes(item.id)) : parsed;
  }, [file, inline, live?.content?.ids, selectedId]);
  const target = targets.find((item) => item.id === selectedId) ?? (inline ? undefined : targets[0]);
  const liveElement = useMemo(() => {
    if (!inline || !target) return undefined;
    if (live?.content?.selectedElement?.id === target.id) return live.content.selectedElement;
    return live?.content?.elements?.find((item) => item.id === target.id);
  }, [inline, live?.content?.elements, live?.content?.selectedElement, target]);
  const [frameComputedStyle, setFrameComputedStyle] = useState<{ key: string; style: HtmlLiveComputedStyle }>();
  const computedKey = `${file?.path ?? ""}:${target?.id ?? ""}`;
  const computedStyle: HtmlLiveComputedStyle | undefined = inline
    ? (liveElement?.computedStyle ?? (target ? live?.content?.computedStyles?.[target.id] : undefined) ?? (liveElement ? {
        fontWeight: liveElement.fontWeight,
        textAlign: liveElement.textAlign,
        color: liveElement.color,
        fontSize: liveElement.fontSize,
      } : undefined))
    : (frameComputedStyle?.key === computedKey ? frameComputedStyle.style : undefined);
  const fontSize = target?.styles.fontSize ?? "";
  const computedFontSize = computedStyle?.fontSize ?? "";
  const editableFontSize = /^\d+(?:\.\d+)?px$/u.test(fontSize) && Number.parseFloat(fontSize) >= 1 && Number.parseFloat(fontSize) <= 512 ? fontSize.replace(/px$/u, "") : "";
  const semanticBold = target !== undefined && SEMANTIC_BOLD_TAGS.has(target.tagName.toLowerCase());
  const computedHasStaleInlineWeight = inline && target?.styles.fontWeight === undefined && Boolean(liveElement?.style?.fontWeight);
  const baselineBold = !computedHasStaleInlineWeight && computedStyle?.fontWeight !== undefined && target?.styles.fontWeight === undefined
    ? isBoldWeight(computedStyle.fontWeight)
    : semanticBold;
  const [unoverrideIsBold, setUnoverrideIsBold] = useState<{ key: string; bold: boolean }>();
  if (target && target.styles.fontWeight === undefined && !computedHasStaleInlineWeight && (unoverrideIsBold?.key !== computedKey || unoverrideIsBold.bold !== baselineBold)) {
    setUnoverrideIsBold({ key: computedKey, bold: baselineBold });
  }
  const naturalBold = unoverrideIsBold?.key === computedKey ? unoverrideIsBold.bold : baselineBold;
  const effectiveBold = target !== undefined && (target.styles.fontWeight !== undefined
    ? isBoldWeight(target.styles.fontWeight)
    : computedHasStaleInlineWeight
      ? naturalBold
      : computedStyle?.fontWeight !== undefined
        ? isBoldWeight(computedStyle.fontWeight)
        : semanticBold);
  const hasStyleOverrides = target !== undefined && Object.values(target.styles).some((value) => Boolean(value));
  // Typing updates the draft immediately; the preview waits for a short typing pause.
  const [previewSource, setPreviewSource] = useState(html);
  useEffect(() => {
    if (inline) return;
    const timer = window.setTimeout(() => setPreviewSource(html), 300);
    return () => window.clearTimeout(timer);
  }, [html, inline]);
  const preview = useMemo(() => {
    const channel = globalThis.crypto.randomUUID();
    if (inline) return { channel };
    try {
      const document = prototypeDocumentForContext({ ...prototype, html: previewSource });
      if (document.kind !== "html") throw new Error("Expected an HTML App.");
      const sourcePath = previewSource.files.some((item) => item.path === pagePath && /\.html?$/iu.test(item.path)) ? pagePath : previewSource.entrypoint;
      return { channel, html: renderHtmlContentEditorHtml(document, sourcePath, channel) };
    } catch (cause) {
      return { channel, error: cause instanceof Error ? cause.message : "The edit preview could not be loaded." };
    }
  }, [prototype, previewSource, pagePath, inline]);
  useEffect(() => {
    if (inline || !target) return;
    const readComputed = () => {
      try {
        const doc = frame.current?.contentDocument;
        const element = doc?.querySelector(`[data-canvas-content-id="${CSS.escape(target.id)}"]`);
        if (element && frame.current?.contentWindow) {
          const style = frame.current.contentWindow.getComputedStyle(element);
          setFrameComputedStyle({
            key: computedKey,
            style: {
              fontWeight: style.fontWeight,
              textAlign: style.textAlign,
              color: style.color,
              fontSize: style.fontSize,
              backgroundColor: style.backgroundColor,
            },
          });
        }
      } catch {
        // Sandboxed opaque-origin iframe: computed styles are unavailable without allow-same-origin.
      }
    };
    readComputed();
  }, [computedKey, inline, preview.html, target]);
  useEffect(() => {
    const select = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || !event.data || typeof event.data !== "object") return;
      const message = event.data as { type?: unknown; channel?: unknown; id?: unknown };
      if (message.type !== "canvas-html-content-select" || message.channel !== preview.channel || previewSource !== html) return;
      if (typeof message.id === "string" && targets.some((item) => item.id === message.id)) setSelection(message.id);
    };
    window.addEventListener("message", select);
    return () => window.removeEventListener("message", select);
  }, [preview.channel, targets, previewSource, html]);
  const update = (change: { text?: string; styles?: Partial<HtmlContentTarget["styles"]> }) => {
    if (readOnly || !file || !target) return false;
    try {
      const content = updateHtmlContent(file.content, target.id, change);
      setSelection(target.id);
      onContentChange?.(file.path, target.id);
      live?.send({ type: "canvas-html-content-patch", pagePath: file.path, changes: [{ id: target.id, ...change }] });
      onChange({ ...html, files: html.files.map((item) => item.path === file.path ? { ...item, content } : item) });
      setError(undefined);
      return true;
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The content could not be changed."); return false; }
  };
  const previewFrame = <iframe ref={frame} title="Editable App content" sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={preview.html} />;
  return <section className={`html-content-editor${inline ? " html-content-inline" : ""}`}>
    <div className="html-content-toolbar"><div><h3>Edit page content</h3><p>{inline ? "Select text directly in the App. Tabs and navigation stay interactive." : "Select text in the preview to edit it."}</p></div>{inline ? null : <label>Page<select aria-label="Content page" value={file?.path ?? ""} onChange={(event) => { setPagePath(event.target.value); setSelection(undefined); setError(undefined); }}>{pages.map((page) => <option value={page.path} key={page.path}>{page.path}</option>)}</select></label>}</div>
    <div className="html-content-layout">
      {inline ? null : <div className={`html-content-preview${prototype.deviceFrame ? " device-content-preview" : ""}`}>
        {preview.html === undefined ? <p role="alert">{preview.error}</p> : prototype.deviceFrame ? <DevicePreviewStage deviceFrame={prototype.deviceFrame} viewport={prototype.defaultViewport ?? { width: 390, height: 844 }}>{previewFrame}</DevicePreviewStage> : <div className="html-content-preview-page" style={{ maxWidth: prototype.defaultViewport?.width }}>{previewFrame}</div>}
      </div>}
      <div className="html-content-fields">
        {inline && targets.length > 0 || target !== undefined ? <label>Page content<select aria-label="Page content" value={target?.id ?? ""} onChange={(event) => { if (live) live.send({ type: "canvas-html-content-select", id: event.target.value }); else setSelection(event.target.value); setError(undefined); }}>{inline ? <option value="" disabled>Select text in the App</option> : null}{targets.map((item) => <option key={item.id} value={item.id}>{item.tagName} · {item.text.trim().slice(0, 100) || "Empty text"}</option>)}</select></label> : null}
        {target === undefined ? <p>{inline ? "Select the text you want to change on the current Tab." : "No editable text was found on this page. Use Source or ask Canvas to change content created by JavaScript."}</p> : <>
          <label>Text<textarea aria-label="Text content" rows={4} value={target.text} readOnly={readOnly} onChange={(event) => update({ text: event.target.value })} /></label>
          <div className="html-content-style-grid">
            <label>Text color<StyleField key={`${file?.path}:${target.id}:color:${target.styles.color ?? ""}`} label="Text color" placeholder={computedStyle?.color || "e.g. #172033"} value={target.styles.color ?? ""} readOnly={readOnly} onChange={(value) => update({ styles: { color: value } })} /></label>
            <label>Background<StyleField key={`${file?.path}:${target.id}:background:${target.styles.backgroundColor ?? ""}`} label="Background color" placeholder={computedStyle?.backgroundColor && computedStyle.backgroundColor !== "rgba(0, 0, 0, 0)" ? computedStyle.backgroundColor : "e.g. #ffffff"} value={target.styles.backgroundColor ?? ""} readOnly={readOnly} onChange={(value) => update({ styles: { backgroundColor: value } })} /></label>
            <label>Font size (px)<StyleField key={`${file?.path}:${target.id}:size:${target.styles.fontSize ?? ""}`} label="Font size" numeric placeholder={(fontSize || computedFontSize).replace(/px$/u, "") || "From page style"} value={editableFontSize} readOnly={readOnly} onChange={(value) => update({ styles: { fontSize: value === "" ? "" : `${value}px` } })} /></label>
            <label>Alignment<select aria-label="Text alignment" value={target.styles.textAlign ?? ""} disabled={readOnly} onChange={(event) => update({ styles: { textAlign: event.target.value } })}><option value="">{computedStyle?.textAlign ? `From page style (${computedStyle.textAlign})` : "From page style"}</option>{["left", "center", "right", "justify", "start", "end"].map((value) => <option value={value} key={value}>{value}</option>)}</select></label>
          </div>
          <div className="html-content-weight-row">
            <label className="design-review-checkbox"><input type="checkbox" aria-label="Bold text" checked={effectiveBold} disabled={readOnly} onChange={(event) => {
              const wantBold = event.target.checked;
              const nextWeight = wantBold
                ? (naturalBold && target.styles.fontWeight !== undefined ? "" : "bold")
                : (!naturalBold && target.styles.fontWeight !== undefined ? "" : "normal");
              update({ styles: { fontWeight: nextWeight } });
            }} />Bold text</label>
            {hasStyleOverrides ? <button type="button" className="html-content-clear-styles" disabled={readOnly} onClick={() => update({ styles: { color: "", backgroundColor: "", fontSize: "", textAlign: "", fontWeight: "" } })}>Reset text styles</button> : null}
          </div>
        </>}
        {error === undefined ? null : <p role="alert">{error}</p>}
        <p className="html-content-help">{inline ? "Alt-click a button or link to edit its label. Edit text created by JavaScript in Source or with Ask Canvas." : "Use Preview to try buttons and navigation. Edit text created by JavaScript in Source or with Ask Canvas."}</p>
      </div>
    </div>
  </section>;
}

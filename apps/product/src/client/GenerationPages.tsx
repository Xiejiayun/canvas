import { renderHtmlPrototypeHtml, type HtmlPrototypeDocument } from "@societas/prototype-artifacts";
import { memo, useMemo } from "react";
import { countLabel } from "./count-label";
import { generationInterruptionLabel, generationPageSize, prototypeSize, type Prototype } from "./model";
import { GenerationActivity } from "./GenerationActivity";

const PagePreview = memo(function PagePreview({ document, title }: { document: HtmlPrototypeDocument; title: string }) {
  const preview = useMemo(() => {
    try { return { html: renderHtmlPrototypeHtml(document) }; }
    catch (error) { return { error: error instanceof Error ? error.message : "This page preview is unavailable." }; }
  }, [document]);
  return preview.error === undefined
    ? <div className="generation-page-preview" inert><iframe title={`${title} generation preview`} sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer" srcDoc={preview.html} tabIndex={-1} /></div>
    : <p className="generation-page-error" role="alert">{preview.error}</p>;
});

export function GenerationPages({ prototype }: { prototype: Prototype }) {
  const pages = prototype.generationPages ?? [];
  const entryPreview = pages.length === 1 && pages[0]?.scope === "entrypoint";
  const failed = prototype.status === "failed" || prototype.status === "interrupted";
  const readyCount = pages.filter((page) => page.document !== undefined).length;
  const steps = prototype.generationSteps ?? [];
  const activeTask = steps.find((step) => step.status === "active")?.label ?? prototype.generationLabel;
  const previewStatus = entryPreview ? "App draft preview · Not yet approved" : `${readyCount} of ${countLabel(pages.length, "page")} ready`;
  return <section className={`generation-pages nodrag${failed ? " failed" : ""}`} style={prototypeSize(prototype)} aria-label={entryPreview ? "App draft being generated" : "Pages being generated"}>
    {failed ? <span className="sr-only">{previewStatus}</span> : <div className="generation-pages-progress">
      <div className="generation-pages-counts" role="status"><strong>{previewStatus}</strong>{steps.length === 0 ? null : <span>{steps.filter((step) => step.status === "complete").length} of {countLabel(steps.length, "step")} complete{steps.some((step) => step.status === "skipped") ? ` · ${steps.filter((step) => step.status === "skipped").length} skipped` : null}</span>}</div>
      {entryPreview ? null : <progress value={readyCount} max={pages.length} aria-label="Pages ready" />}
      <GenerationActivity prototype={prototype} />
    </div>}
    {failed ? <p className="generation-pages-failure" role="status"><strong>{generationInterruptionLabel(prototype)}</strong><span>{prototype.generationLabel ?? "The request could not be completed."}</span></p> : null}
    <div className="generation-page-row">
      {pages.map((page, index) => {
        const size = generationPageSize(prototype, page);
        const label = page.document !== undefined ? entryPreview ? "Draft entry view" : "Ready" : failed ? "Not completed" : page.status === "active" ? "Creating" : page.status === "complete" ? "Preparing preview" : "Waiting";
        return <article className={`generation-page ${page.document !== undefined ? "ready" : page.status}`} key={page.id} data-generation-page={page.id} data-page-status={page.status} style={{ width: size.width }}>
          <header><strong><span>{index + 1}</span>{page.title}</strong><small>{label}</small></header>
          <div className="generation-page-content" style={size}>
            {page.document !== undefined ? <PagePreview document={page.document} title={page.title} />
              : <div className="generation-page-placeholder">
                {!failed && page.status !== "pending" ? <span className="canvas-generation-spinner" aria-hidden="true" /> : <span className="generation-page-number" aria-hidden="true">{index + 1}</span>}
                <strong>{label}</strong><p>{!failed && page.status === "active" ? activeTask ?? page.title : page.title}</p>
                {failed ? null : <small>{page.status === "pending" ? "Waiting for the previous page" : "The preview appears as soon as this page is ready."}</small>}
              </div>}
          </div>
        </article>;
      })}
    </div>
  </section>;
}

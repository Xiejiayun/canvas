import { renderHtmlPrototypeHtml, type HtmlPrototypeDocument } from "@societas/prototype-artifacts";
import { memo, useMemo } from "react";
import { generationPageSize, prototypeSize, type Prototype } from "./model";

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
  const failed = prototype.status === "failed";
  const readyCount = pages.filter((page) => page.document !== undefined).length;
  return <section className={`generation-pages nodrag${failed ? " failed" : ""}`} style={prototypeSize(prototype)} aria-label="Pages being generated">
    <span className="sr-only" role="status">{readyCount} of {pages.length} pages ready</span>
    {failed ? <p className="generation-pages-failure" role="alert"><strong>Generation stopped</strong><span>{prototype.generationLabel ?? "The request could not be completed."}</span></p> : null}
    <div className="generation-page-row">
      {pages.map((page, index) => {
        const size = generationPageSize(prototype, page);
        const label = page.document !== undefined ? "Ready" : failed ? "Not completed" : page.status === "active" ? "Creating" : page.status === "complete" ? "Preparing preview" : "Waiting";
        return <article className={`generation-page ${page.document !== undefined ? "ready" : page.status}`} key={page.id} data-generation-page={page.id} data-page-status={page.status} style={{ width: size.width }}>
          <header><strong><span>{index + 1}</span>{page.title}</strong><small>{label}</small></header>
          <div className="generation-page-content" style={size}>
            {page.document !== undefined ? <PagePreview document={page.document} title={page.title} />
              : <div className="generation-page-placeholder">
                {!failed && page.status !== "pending" ? <span className="canvas-generation-spinner" aria-hidden="true" /> : <span className="generation-page-number" aria-hidden="true">{index + 1}</span>}
                <strong>{label}</strong><p>{page.title}</p>
              </div>}
          </div>
        </article>;
      })}
    </div>
  </section>;
}

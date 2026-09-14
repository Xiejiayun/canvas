import type { HtmlPrototypeDocument } from "@societas/prototype-artifacts";

type HtmlSource = Pick<HtmlPrototypeDocument, "purpose" | "entrypoint" | "files">;

/** Page paths come from canonical source files, never from a second manifest. */
export function htmlDesignPages(html: HtmlSource): string[] {
  return html.files.filter((file) => /\.html?$/iu.test(file.path)).map((file) => file.path)
    .sort((left, right) => left === html.entrypoint ? -1 : right === html.entrypoint ? 1 : left.localeCompare(right));
}

export function htmlDesignPagePath(html: HtmlSource, selected?: string): string {
  return html.purpose === "design" && selected !== undefined && htmlDesignPages(html).includes(selected) ? selected : html.entrypoint;
}

/** Change the render target without rewriting the saved entrypoint or source. */
export function htmlDesignPreviewDocument(document: HtmlPrototypeDocument, selected?: string): HtmlPrototypeDocument {
  const entrypoint = htmlDesignPagePath(document, selected);
  return entrypoint === document.entrypoint ? document : { ...document, entrypoint };
}

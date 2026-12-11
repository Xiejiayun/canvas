import { memo, useMemo } from "react";
import type { HtmlPrototypeDocument } from "@societas/prototype-artifacts";
import { htmlDesignPages } from "./html-design-pages";

export const HtmlDesignPagePicker = memo(function HtmlDesignPagePicker({ html, selected, onChange }: {
  html: Pick<HtmlPrototypeDocument, "purpose" | "entrypoint" | "files">;
  selected?: string;
  onChange(path: string): void;
}) {
  const pages = useMemo(() => html.purpose === "design" ? htmlDesignPages(html) : [], [html]);
  if (html.purpose !== "design") return null;
  const selectedPath = selected !== undefined && pages.includes(selected) ? selected : pages[0] ?? html.entrypoint;
  return <label className="html-design-page-picker nodrag nopan" onPointerDown={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}>
    <span>Design</span>
    <select aria-label="Design page" value={selectedPath} onChange={(event) => onChange(event.target.value)}>
      {pages.map((path) => <option key={path} value={path}>{path}</option>)}
    </select>
  </label>;
});

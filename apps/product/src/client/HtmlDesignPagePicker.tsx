import type { HtmlPrototypeDocument } from "@societas/prototype-artifacts";
import { htmlDesignPagePath, htmlDesignPages } from "./html-design-pages";

export function HtmlDesignPagePicker({ html, selected, onChange }: {
  html: Pick<HtmlPrototypeDocument, "purpose" | "entrypoint" | "files">;
  selected?: string;
  onChange(path: string): void;
}) {
  if (html.purpose !== "design") return null;
  return <label className="html-design-page-picker nodrag nopan" onPointerDown={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}>
    <span>Design</span>
    <select aria-label="Design page" value={htmlDesignPagePath(html, selected)} onChange={(event) => onChange(event.target.value)}>
      {htmlDesignPages(html).map((path) => <option key={path} value={path}>{path}</option>)}
    </select>
  </label>;
}

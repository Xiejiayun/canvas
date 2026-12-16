import { collectHtmlScriptReferences, MAX_HTML_APP_BYTES, MAX_HTML_APP_FILES, type GeneratedSourceFile } from "@societas/prototype-artifacts";
import { HTML_DESIGN_FONTS, HTML_DESIGN_ICON_LICENSE, HTML_DESIGN_ICON_PATHS } from "./html-design-assets-data.js";
import { HTML_DESIGN_ICON_SHORTLIST } from "./html-design-icon-catalog.js";
import { HTML_DESIGN_MEDIA_GUIDANCE, materializeHtmlDesignMedia } from "./html-design-media.js";

const DIRECTORY = "canvas-assets/";
const TYPOGRAPHY_PATH = `${DIRECTORY}typography.css`;
const SPRITE_PATH = `${DIRECTORY}icons.svg`;
const LICENSE_PATH = `${DIRECTORY}LICENSES.txt`;
const SOURCE_ORIGIN = "https://canvas-app.invalid/";
const ICON_ATTRIBUTES = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"';
const LATIN_RANGE = "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD";
const ICON_LICENSE_METADATA = `<metadata>${HTML_DESIGN_ICON_LICENSE.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</metadata>`;

/** Portable resources and concrete usage guidance without imposing a visual theme. */
export const HTML_DESIGN_ASSET_GUIDANCE = `${HTML_DESIGN_MEDIA_GUIDANCE}\n\nPortable design assets are available without a CDN or build step. Choose assets that fit the brief; they do not prescribe a layout, palette or visual style.
- Add <link rel="stylesheet" href="canvas-assets/typography.css"> to use "Inter Variable" (sans, weights 100-900) and "Newsreader Variable" (editorial serif, weights 200-800). Apply these families explicitly and provide system-ui/sans-serif or Georgia/serif fallbacks. These are Latin fonts; other scripts use system fallbacks. No global styles or resets are imposed.
- ${Object.keys(HTML_DESIGN_ICON_PATHS).length} Lucide outline icons are available as canvas-assets/icons/NAME.svg. Choose by the action, destination, object or status the user should recognize. These are functional visual cues, not just decoration. Start with the exact names grouped below; the full catalog is available to file-enabled workflows. Reuse the same icon for the same meaning throughout the App.
- For icons that follow text color, including dark themes and selected states, use a CSS mask: .icon{display:inline-block;width:1em;height:1em;flex-shrink:0;background:currentColor;mask:var(--icon) center/contain no-repeat}. Example: <button type="button" aria-label="Search"><span class="icon" style="--icon:url('canvas-assets/icons/search.svg')" aria-hidden="true"></span></button>. Set the parent font-size/color deliberately and give the button its own usable hit area. With visible button text, the icon stays aria-hidden and the text names the action. An SVG loaded through <img> does not inherit the page's currentColor; use <img src="canvas-assets/icons/search.svg" width="20" height="20" alt=""> only where its default dark stroke is appropriate.
- Keep icon URLs literal, including every alternate state in HTML/CSS/JavaScript source so the host can include them. For example, a saved-item toggle can switch between literal bookmark.svg and bookmark-check.svg paths; do not build paths with string concatenation or template substitution. Repeated uses of a name share one asset file. Each distinct SVG counts toward the 64-file App budget; reuse relevant icons across pages.
- External SVG <use> is not supported in the offline runtime; use individual SVG images/masks, or author inline SVG geometry.
Common exact names by purpose (a starting point, not required UI sections):
${HTML_DESIGN_ICON_SHORTLIST}
Paths are relative to the referencing file; use ../canvas-assets/ from a nested page or stylesheet. Reference only the assets you use. Do not create placeholder asset files, invent icon names, generate/read/copy base64, or rewrite existing canvas-assets files. The host supplies the referenced assets and their licenses as canonical source before preview, saving and export. Both fonts together add about 150 KiB to the 2 MiB source limit.`;

const LICENSES = [
  "Canvas portable design assets. Fonts are unchanged Latin WOFF2 subsets; icon paths are unchanged Lucide geometry.",
  ...HTML_DESIGN_FONTS.map(font => `${font.family}: ${font.source}/files/${font.file}\nSHA-256: ${font.sha256}\n\n${font.license}`),
  `Lucide icons: lucide-react@1.24.0\n\n${HTML_DESIGN_ICON_LICENSE}`,
].join("\n\n--------------------\n\n") + "\n";

function typography(): string {
  return HTML_DESIGN_FONTS.map(font => `/* ${font.source}/files/${font.file}\n${font.license}\n*/
@font-face{font-family:"${font.family}";font-style:normal;font-display:swap;font-weight:${font.weight};src:url("data:font/woff2;base64,${font.base64}") format("woff2");unicode-range:${LATIN_RANGE};}`).join("\n\n") + "\n";
}

function iconSource(name: keyof typeof HTML_DESIGN_ICON_PATHS): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" ${ICON_ATTRIBUTES}>${ICON_LICENSE_METADATA}${HTML_DESIGN_ICON_PATHS[name]}</svg>\n`;
}

function sprite(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg">${ICON_LICENSE_METADATA}<defs>${Object.entries(HTML_DESIGN_ICON_PATHS).map(([name, paths]) => `<symbol id="${name}" ${ICON_ATTRIBUTES}>${paths}</symbol>`).join("")}</defs></svg>\n`;
}

function requestedAssets(files: GeneratedSourceFile[]): Set<string> {
  const paths = new Set<string>();
  const scan = (source: string, basePath: string) => {
    // Literal HTML attributes, CSS URLs/imports and JavaScript resource strings.
    // Resolve relative paths just as the canonical offline source preparer does.
    const references = source.matchAll(/(?:^|[\s"'`(=])((?:\.{1,2}\/|\/)*canvas-assets\/(?:typography\.css|icons(?:\/[a-z0-9-]+)?\.svg)(?:[?#][^\s"'`()<>]*)?)(?=$|[\s"'`()<>])/gu);
    for (const match of references) {
      const base = `${SOURCE_ORIGIN}${basePath.split("/").map(encodeURIComponent).join("/")}`;
      const url = new URL(match[1]!, base);
      const path = decodeURIComponent(url.pathname.slice(1));
      if (path.startsWith(DIRECTORY)) paths.add(path);
    }
  };
  for (const file of files) {
    if (!/\.(?:html?|css|svg)$/iu.test(file.path) || file.path.startsWith(DIRECTORY)) continue;
    const source = /\.html?$/iu.test(file.path) ? file.content.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/giu, "") : file.content;
    scan(source, file.path);
  }
  for (const { reference, basePath } of collectHtmlScriptReferences(files)) scan(reference, basePath);
  for (const file of files) {
    if (!/\.m?js$/iu.test(file.path) || file.path.startsWith(DIRECTORY)) continue;
    // Catch standalone JS modules not yet linked from HTML, resolving root-relative canvas-assets/ safely.
    for (const match of file.content.matchAll(/(?:^|[\s"'`(=])((?:\.{1,2}\/|\/)*canvas-assets\/(?:typography\.css|icons(?:\/[a-z0-9-]+)?\.svg)(?:[?#][^\s"'`()<>]*)?)(?=$|[\s"'`()<>])/gu)) {
      const ref = match[1]!;
      const base = ref.startsWith("canvas-assets/") ? `${SOURCE_ORIGIN}index.html` : `${SOURCE_ORIGIN}${file.path.split("/").map(encodeURIComponent).join("/")}`;
      const path = decodeURIComponent(new URL(ref, base).pathname.slice(1));
      if (path.startsWith(DIRECTORY)) paths.add(path);
    }
  }
  return paths;
}

/** Add only referenced host assets. Preserve every authored file and enforce the canonical source budget. */
export function materializeHtmlDesignAssets(files: GeneratedSourceFile[]): GeneratedSourceFile[] {
  const output = materializeHtmlDesignMedia(files);
  const initialLength = output.length;
  const existing = new Set(files.map(file => file.path.toLowerCase()));
  const append = (path: string, content: string) => {
    if (existing.has(path.toLowerCase())) return;
    output.push({ path, content }); existing.add(path.toLowerCase());
  };
  for (const path of requestedAssets(files)) {
    if (existing.has(path.toLowerCase())) continue;
    if (path === TYPOGRAPHY_PATH) append(path, typography());
    else if (path === SPRITE_PATH) append(path, sprite());
    else {
      const name = path.slice(`${DIRECTORY}icons/`.length, -".svg".length);
      if (!Object.hasOwn(HTML_DESIGN_ICON_PATHS, name)) throw new Error(`Unknown portable icon ${JSON.stringify(name)}. Choose a name from the design asset catalog.`);
      append(path, iconSource(name as keyof typeof HTML_DESIGN_ICON_PATHS));
    }
  }
  if (output.length !== initialLength) append(LICENSE_PATH, LICENSES);
  if (output.length > MAX_HTML_APP_FILES) throw new Error(`HTML App including portable design assets exceeds ${MAX_HTML_APP_FILES} source files. Use fewer icon files or author simple inline SVG geometry.`);
  const bytes = output.reduce((total, file) => total + new TextEncoder().encode(file.content).byteLength, 0);
  if (bytes > MAX_HTML_APP_BYTES) throw new Error(`HTML App including portable design assets exceeds ${MAX_HTML_APP_BYTES / 1024} KiB. Reduce source size before submitting.`);
  return output;
}

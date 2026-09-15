import { collectHtmlScriptReferences, type GeneratedSourceFile } from "@societas/prototype-artifacts";
import { HTML_DESIGN_MEDIA_ASSETS, HTML_DESIGN_MEDIA_LICENSES } from "./html-design-media-data.js";

const ASSET_ORIGIN = "https://canvas-app.invalid/";
const paths = Object.keys(HTML_DESIGN_MEDIA_ASSETS);
const avatarNames = paths.filter(path => path.startsWith("canvas-assets/avatars/")).map(path => path.slice("canvas-assets/avatars/".length));
const illustrations = Object.entries(HTML_DESIGN_MEDIA_ASSETS).filter(([, asset]) => asset.family === "open-peeps");

/** Reference metadata only: SVG bodies remain in the host until an App uses them. */
export const HTML_DESIGN_MEDIA_CATALOG = [
  "Canvas portable avatars and illustrations",
  "These are optional, pre-generated SVG specimens, not real-person photographs or an image-generation service. Use an exact literal path. Reuse one avatar for the same person; keep avatar style consistent within a list. Illustrations fit onboarding, welcome and empty states. They do not replace product, food, property or other subject-specific photographs.",
  "The catalog is reference data outside app/. Do not copy this catalog or SVG bodies into authored source: the host supplies referenced files and their family notices before validation, preview, saving and export.",
  "",
  ...Object.entries(HTML_DESIGN_MEDIA_ASSETS).map(([path, asset]) => [path, asset.title, asset.description, asset.keywords.join(", "), asset.family === "dicebear" ? "DiceBear CC0 design" : "Open Peeps CC0"].join(" | ")),
  "",
].join("\n");

export const HTML_DESIGN_MEDIA_GUIDANCE = [
  "Portable commercial-use media are also available without a network or npm runtime:",
  "- Initials specimens contain fixed letters. Match them to the visible account name, or choose a portrait/geometric style instead. Never imply a fixed-letter sample was generated from an arbitrary user name. Exact mapping: " + Object.entries(HTML_DESIGN_MEDIA_ASSETS).filter(([path]) => path.startsWith("canvas-assets/avatars/initials-")).map(([path, asset]) => path.slice("canvas-assets/avatars/".length) + " = " + asset.title).join("; ") + ".",
  "- " + avatarNames.length + ' pre-generated DiceBear CC0 avatars: use <img src="canvas-assets/avatars/notionists-01.svg" alt=""> beside a visible member name, or supply useful alt text when the image conveys information. The App chooses the surrounding background, shape and size. These are a finite catalog of samples, not portraits of real people. Choose one consistent style for a people list and reuse the same file for the same person. Exact filenames under canvas-assets/avatars/: ' + avatarNames.join(", ") + ".",
  "- Original Open Peeps CC0 illustrations are available under canvas-assets/illustrations/open-peeps/. Choose by page purpose, not as a mandatory decoration:",
  ...illustrations.map(([path, asset]) => "  " + path.slice("canvas-assets/illustrations/open-peeps/".length) + " — " + asset.description),
  '- Example: <img src="canvas-assets/illustrations/open-peeps/sitting-relaxed.svg" alt=""> for a relevant decorative welcome or empty state. Preserve aspect ratio with object-fit:contain; do not stretch people. Supplied user images and references take priority. Do not substitute these people for food, products or other factual imagery.',
  "- Reference complete literal paths in HTML/CSS/JavaScript, including every alternate state. Resolve ../canvas-assets/ from nested files. Never construct resource paths dynamically, invent filenames, redraw an available asset as a crude placeholder, or copy SVG/base64 into the model response. The host supplies only selected assets with their license files, all within the existing 64-file/2 MiB App budget. Do not show licensing metadata as product UI.",
].join("\n");

function requestedMedia(files: readonly GeneratedSourceFile[]): Set<string> {
  const result = new Set<string>();
  const scan = (source: string, basePath: string) => {
    const references = source.matchAll(/(?:^|[\s"'\x60(=])((?:\.{1,2}\/|\/)*canvas-assets\/(?:avatars|illustrations)\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.svg(?:[?#][^\s"'\x60()<>]*)?)(?=$|[\s"'\x60()<>])/gu);
    for (const reference of references) {
      const base = ASSET_ORIGIN + basePath.split("/").map(encodeURIComponent).join("/");
      const path = decodeURIComponent(new URL(reference[1]!, base).pathname.slice(1));
      if (path.startsWith("canvas-assets/")) result.add(path);
    }
  };
  for (const file of files) {
    if (!/\.(?:html?|css|svg)$/iu.test(file.path) || file.path.startsWith("canvas-assets/")) continue;
    // Inline JavaScript is handled by the parser below, with its correct URL
    // context. Non-executable script data is not an image reference by itself.
    const source = /\.html?$/iu.test(file.path) ? file.content.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/giu, "") : file.content;
    scan(source, file.path);
  }
  for (const { reference, basePath } of collectHtmlScriptReferences(files)) scan(reference, basePath);
  return result;
}

/** Append selected resources and dedicated notices; retain all existing authored bytes. */
export function materializeHtmlDesignMedia(files: GeneratedSourceFile[]): GeneratedSourceFile[] {
  const output = [...files];
  const existing = new Set(files.map(file => file.path.toLowerCase()));
  const families = new Set<keyof typeof HTML_DESIGN_MEDIA_LICENSES>();
  const append = (path: string, content: string) => {
    if (existing.has(path.toLowerCase())) return;
    output.push({ path, content });
    existing.add(path.toLowerCase());
  };
  for (const path of requestedMedia(files)) {
    const asset = HTML_DESIGN_MEDIA_ASSETS[path as keyof typeof HTML_DESIGN_MEDIA_ASSETS];
    if (!Object.hasOwn(HTML_DESIGN_MEDIA_ASSETS, path) || asset === undefined) {
      if (existing.has(path.toLowerCase())) continue;
      throw new Error("Unknown portable media asset " + JSON.stringify(path) + ". Choose an exact avatar or illustration path from the supplied catalog.");
    }
    append(path, asset.svg);
    families.add(asset.family);
  }
  for (const file of files) {
    const known = HTML_DESIGN_MEDIA_ASSETS[file.path];
    if (Object.hasOwn(HTML_DESIGN_MEDIA_ASSETS, file.path) && known !== undefined) families.add(known.family);
  }
  for (const family of families) {
    const notice = HTML_DESIGN_MEDIA_LICENSES[family];
    const index = output.findIndex(file => file.path.toLowerCase() === notice.path.toLowerCase());
    if (index < 0) append(notice.path, notice.content);
    else if (output[index]!.content !== notice.content) {
      // These dedicated notice paths are host-managed. Keep authored SVGs and
      // legacy LICENSES.txt intact, but never accept a model's rewritten license.
      output[index] = { ...output[index]!, content: notice.content };
    }
  }
  return output;
}

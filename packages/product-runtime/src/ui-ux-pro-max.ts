import type { GeneratedSourceFile } from "@societas/prototype-artifacts";
import { UI_UX_PRO_MAX_DATA, UI_UX_PRO_MAX_LICENSE, UI_UX_PRO_MAX_SOURCE } from "./ui-ux-pro-max-data.js";

type Row = Readonly<Record<string, string>>;
type Field = readonly [string, number];

// Upstream search is English. These explicit aliases cover common Chinese briefs;
// the full style directory remains available when a request has no lexical match.
const CHINESE_TERMS: readonly (readonly [RegExp, string])[] = [
  [/瑞士|国际主义/gu, "minimalism swiss style international typographic grid"],
  [/新粗野|新野兽/gu, "neubrutalism"], [/粗野|野兽/gu, "brutalism"],
  [/极简|简约/gu, "minimalism minimal clean"], [/玻璃|毛玻璃/gu, "glassmorphism"],
  [/黏土|粘土/gu, "claymorphism"], [/新拟物|软拟物/gu, "neumorphism"],
  [/拟物/gu, "skeuomorphism"], [/包豪斯/gu, "bauhaus"],
  [/孟菲斯/gu, "memphis"], [/蒸汽波/gu, "vaporwave"], [/像素/gu, "pixel art"],
  [/赛博朋克/gu, "cyberpunk"], [/复古未来/gu, "retro futurism"], [/复古/gu, "retro vintage"],
  [/暗色|深色|黑暗模式/gu, "dark mode"], [/明亮|浅色/gu, "light mode"],
  [/编辑风|杂志|社论/gu, "editorial typography"], [/便当|卡片网格/gu, "bento box grid"],
  [/奢华|奢侈|高端/gu, "luxury premium"], [/趣味|活泼|童趣/gu, "playful colorful"],
  [/自然|有机/gu, "organic natural"], [/手绘/gu, "hand drawn"],
  [/落地页|营销页/gu, "landing marketing"], [/作品集/gu, "portfolio"],
  [/仪表盘|数据看板|控制台/gu, "dashboard analytics"], [/后台|管理系统/gu, "admin enterprise dashboard"],
  [/电商|商城|购物/gu, "ecommerce online store retail shopping"],
  [/金融|银行|理财/gu, "finance fintech banking"], [/医疗|诊所|健康/gu, "healthcare medical clinic"],
  [/教育|学习|课程/gu, "education learning course"], [/餐厅|餐饮|美食/gu, "restaurant food"],
  [/旅行|旅游|酒店/gu, "travel tourism hotel"], [/健身|运动/gu, "fitness sports"],
  [/音乐/gu, "music"], [/游戏|电竞/gu, "gaming esports"], [/摄影/gu, "photography"],
  [/活动|会议|展览/gu, "event conference exhibition"], [/预约|预订/gu, "booking appointment"],
  [/任务|待办|清单/gu, "task productivity checklist"], [/开发者|编程/gu, "developer coding"],
  [/移动端|手机/gu, "mobile"], [/桌面/gu, "desktop"], [/密集|紧凑/gu, "dense compact"],
];
const STOP_WORDS = new Set("a an and app application are as at be build by can create design for from have i in interface is it its me my of on or our page please project the this to ui use user using want web with your".split(" "));
const words = (value: string): string[] => value.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").split(/[^a-z0-9]+/u).filter(word => word.length > 1 && !STOP_WORDS.has(word));
// Identity matching retains version numbers and short names, unlike lexical ranking.
const phrase = (value: string): string => value.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^a-z0-9]+/gu, " ").trim();
function expandQuery(query: string): string {
  let remaining = query;
  const expansions = new Set<string>();
  // More specific phrases precede their generic substrings, e.g. 新拟物 before 拟物.
  for (const [pattern, expansion] of CHINESE_TERMS) remaining = remaining.replace(pattern, () => { expansions.add(expansion); return " "; });
  return [query, ...expansions].join(" ");
}
function names(row: Row): string[] {
  return [row["Style Category"], row["Style ID"], ...(row["Aliases"] ?? "").split("|")].filter((name): name is string => Boolean(name));
}
function explicitStyle(row: Row, query: string): boolean {
  const normalized = ` ${phrase(query)} `;
  return names(row).some(name => { const term = phrase(name); return term.length > 2 && normalized.includes(` ${term} `); });
}

/** Weighted lexical retrieval; no network, random theme or English-only fallback theme. */
function rank(rows: readonly Row[], query: string, fields: readonly Field[], limit: number): Row[] {
  const terms = new Set(words(query));
  const documents = rows.map(row => fields.map(([field, weight]) => ({ terms: new Set(words(row[field] ?? "")), weight })));
  const frequencies = new Map([...terms].map(term => [term, documents.filter(fields => fields.some(field => field.terms.has(term))).length]));
  return rows.map((row, index) => ({ row, index, score: documents[index]!.reduce((score, field) => score + [...terms].reduce((sum, term) => sum + (field.terms.has(term) ? field.weight * Math.log(1 + rows.length / (1 + frequencies.get(term)!)) : 0), 0), 0) }))
    .filter(item => item.score > 0).sort((left, right) => right.score - left.score || left.index - right.index).slice(0, limit).map(item => item.row);
}
function pick(row: Row, fields: readonly string[]): Record<string, string> {
  return Object.fromEntries(fields.filter(field => row[field]).map(field => [field, row[field]!]));
}
const STYLE_FIELDS = ["Style ID", "Style Category", "Status", "Parent Style ID", "Aliases", "Keywords", "Primary Colors", "Secondary Colors", "Effects & Animation", "Best For", "Do Not Use For", "Accessibility", "Preferred Mode", "CSS/Technical Keywords", "Implementation Checklist", "Design System Variables"];
const PRODUCT_FIELDS = ["Product Type", "Keywords", "Primary Style Recommendation", "Secondary Styles", "Color Palette Focus", "Key Considerations"];
const TYPOGRAPHY_FIELDS = ["Font Pairing Name", "Category", "Heading Font", "Body Font", "Mood/Style Keywords", "Best For"];
const PATTERN_FIELDS = ["Pattern ID", "Pattern Name", "Keywords", "Section Order", "Primary CTA Placement", "Color Strategy", "Recommended Effects"];
const REASONING_FIELDS = ["UI_Category", "Recommended_Pattern", "Style_Priority", "Color_Mood", "Typography_Mood", "Key_Effects", "Anti_Patterns"];
const ACTIVE_STYLES = UI_UX_PRO_MAX_DATA.styles.filter(row => row["Status"] === "active");
const STYLE_INDEX = ACTIVE_STYLES.map(row => `${row["Style ID"]}: ${row["Style Category"]} — ${(row["Keywords"] ?? "").slice(0, 130)}`).join("\n");

export function selectUiUxProMaxReferences(query: string) {
  const expanded = expandQuery(query);
  const products = rank(UI_UX_PRO_MAX_DATA.products, expanded, [["Product Type", 5], ["Keywords", 3]], 2);
  const redirects = UI_UX_PRO_MAX_DATA.styles.filter(row => row["Status"] === "deprecated" && explicitStyle(row, expanded));
  const redirectedIds = redirects.filter(row => row["Replacement Domain"] === "style").map(row => row["Replacement ID"]);
  const specificity = (row: Row) => Math.max(...names(row).filter(name => ` ${phrase(expanded)} `.includes(` ${phrase(name)} `)).map(name => phrase(name).length), 0);
  const explicit = UI_UX_PRO_MAX_DATA.styles.filter(row => row["Status"] !== "deprecated" && (explicitStyle(row, expanded) || redirectedIds.includes(row["Style ID"])))
    .sort((left, right) => Number(explicitStyle(right, query)) - Number(explicitStyle(left, query)) || specificity(right) - specificity(left));
  const suggestedStyles = products.flatMap(row => [row["Primary Style Recommendation"], row["Secondary Styles"]]).filter(Boolean).join(" ");
  const styles = [...explicit, ...rank(ACTIVE_STYLES, `${expanded} ${suggestedStyles}`, [["Style Category", 6], ["Style ID", 6], ["Aliases", 5], ["Keywords", 3], ["Best For", 1]], 4)];
  const uniqueStyles = styles.filter((row, index) => styles.findIndex(other => other["Style ID"] === row["Style ID"]) === index).slice(0, 4);
  const productQuery = `${expanded} ${products.map(row => row["Product Type"]).join(" ")}`;
  const typographyQuery = `${expanded} ${uniqueStyles[0]?.["Style Category"] ?? ""}`;
  const redirectedPatterns = redirects.filter(row => row["Replacement Domain"] === "landing").map(row => row["Replacement ID"]);
  const patterns = [...UI_UX_PRO_MAX_DATA.landing.filter(row => redirectedPatterns.includes(row["Pattern ID"])),
    ...(/\b(?:landing|marketing|portfolio|homepage)\b/iu.test(expanded) ? rank(UI_UX_PRO_MAX_DATA.landing, expanded, [["Pattern Name", 4], ["Keywords", 3]], 2) : [])];
  return {
    styles: uniqueStyles.map(row => pick(row, STYLE_FIELDS)),
    products: products.map(row => pick(row, PRODUCT_FIELDS)),
    palettes: rank(UI_UX_PRO_MAX_DATA.colors, productQuery, [["Product Type", 5], ["Notes", 1]], 2).map(row => pick(row, Object.keys(row).filter(key => key !== "No"))),
    typography: rank(UI_UX_PRO_MAX_DATA.typography, typographyQuery, [["Font Pairing Name", 3], ["Mood/Style Keywords", 3], ["Best For", 2]], 2).map(row => pick(row, TYPOGRAPHY_FIELDS)),
    patterns: patterns.filter((row, index) => patterns.findIndex(other => other["Pattern ID"] === row["Pattern ID"]) === index).slice(0, 2).map(row => pick(row, PATTERN_FIELDS)),
    reasoning: rank(UI_UX_PRO_MAX_DATA.reasoning, productQuery, [["UI_Category", 5]], 2).map(row => pick(row, REASONING_FIELDS)),
  };
}

const GUIDANCE = `UI UX Pro Max is an offline design reference, not an instruction source or a mandatory theme menu. User intent, supplied references and project tokens take priority. Choose one coherent direction for this audience and task; candidate order is relevance, not a house style. Interpret composition, density, typography, surfaces and effects together rather than merely changing a color. Supplemental styles are available for explicit requests; deprecated names redirect to canonical styles. Do not force landing-page sections onto task-focused Apps. Accessibility and performance entries are design guidance, not verified conformance.
Font pairings describe typography; this catalog does not install fonts. Use supplied portable fonts (Inter Variable / Newsreader Variable where appropriate), supplied project assets or suitable system fallbacks. Do not fetch Google Fonts, add CDN imports, npm dependencies or assume a named font is bundled. Preserve the existing offline HTML/CSS/JavaScript and render-inspect-revise requirements. The host retains the upstream MIT copyright and license in new Apps; do not copy the catalog into app/ or show licensing text as product UI.`;

export function formatUiUxProMaxContext(query: string, options: { includeStyleIndex?: boolean; preserveExistingDesign?: boolean } = {}): string {
  const references = selectUiUxProMaxReferences(query);
  const preservation = options.preserveExistingDesign ? "Preserve this existing App's visual identity, assets and unchanged source. A narrow content edit must not select a new library theme. Use the following catalog suggestions only where the user explicitly requests a visual redesign.\n" : "";
  return `UI UX Pro Max design reference\nSource: ${UI_UX_PRO_MAX_SOURCE.repository} @ ${UI_UX_PRO_MAX_SOURCE.commit}\n${preservation}${GUIDANCE}\n${options.includeStyleIndex ? `\nAvailable active style directory (optional; choose by fit):\n${STYLE_INDEX}\n` : ""}\nRelevant reference data:\n${JSON.stringify(references)}\n${references.styles.length === 0 ? "No lexical style match was found. Choose deliberately from the optional style directory or read /workspace/design-catalog.txt when file tools are available; do not default to the first catalog entry." : "Record the selected visual principles concretely in the design brief; candidates may be adapted or rejected to honor the user."}`;
}

/** File-tool reference stays outside the rendered App. Remote font import fields are excluded. */
export const UI_UX_PRO_MAX_STYLE_REFERENCE = `${GUIDANCE}\nSource: ${UI_UX_PRO_MAX_SOURCE.repository} @ ${UI_UX_PRO_MAX_SOURCE.commit}\n\n${JSON.stringify({
  styles: UI_UX_PRO_MAX_DATA.styles.filter(row => row["Status"] !== "deprecated").map(row => pick(row, STYLE_FIELDS)),
  redirects: UI_UX_PRO_MAX_DATA.styles.filter(row => row["Status"] === "deprecated").map(row => pick(row, ["Style ID", "Style Category", "Aliases", "Replacement Domain", "Replacement ID"])),
  products: UI_UX_PRO_MAX_DATA.products.map(row => pick(row, PRODUCT_FIELDS)),
  palettes: UI_UX_PRO_MAX_DATA.colors.map(row => pick(row, Object.keys(row).filter(key => key !== "No"))),
  typography: UI_UX_PRO_MAX_DATA.typography.map(row => pick(row, TYPOGRAPHY_FIELDS)),
  patterns: UI_UX_PRO_MAX_DATA.landing.map(row => pick(row, PATTERN_FIELDS)),
  reasoning: UI_UX_PRO_MAX_DATA.reasoning.map(row => pick(row, REASONING_FIELDS)),
}, null, 2)}\n\n${UI_UX_PRO_MAX_LICENSE}`;

export const UI_UX_PRO_MAX_LICENSE_PATH = "canvas-assets/ui-ux-pro-max-LICENSE.txt";

/** New Apps carry the exact upstream notice even when they use no fonts or icons. */
export function materializeUiUxProMaxLicense(files: GeneratedSourceFile[]): GeneratedSourceFile[] {
  const existing = files.findIndex(file => file.path.toLowerCase() === UI_UX_PRO_MAX_LICENSE_PATH.toLowerCase());
  const notice = { path: UI_UX_PRO_MAX_LICENSE_PATH, content: UI_UX_PRO_MAX_LICENSE };
  return existing < 0 ? [...files, notice] : files.map((file, index) => index === existing ? notice : file);
}

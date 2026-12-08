import type { Prototype } from "./model";
import type { CanvasCategoryCounts, CanvasGenerationActivity } from "./canvas-sessions";

export type HomeCategory = "all" | "app" | "web" | "diagram" | "poster" | "scene";

export interface HomeSession {
  sessionId: string;
  title: string;
  updatedAt: string;
  prototypeCount: number;
  generationActivity?: CanvasGenerationActivity;
  categoryCounts?: CanvasCategoryCounts;
}

export function canvasActivityLabel(activity: CanvasGenerationActivity | undefined, locale: "en" | "zh" = "zh"): string | undefined {
  if (activity === undefined) return undefined;
  const labels = locale === "zh" ? { running: "正在生成", interrupted: "已中断", failed: "生成失败" } : { running: "running", interrupted: "interrupted", failed: "failed" };
  return (["running", "interrupted", "failed"] as const).filter(key => activity[key] > 0).map(key => `${activity[key]} ${labels[key]}`).join(" · ") || undefined;
}

export function canvasCategoryCounts(prototypes: ReadonlyArray<Pick<Prototype, "kind">>): Record<Exclude<HomeCategory, "all">, number> {
  const counts = { app: 0, web: 0, diagram: 0, poster: 0, scene: 0 };
  for (const prototype of prototypes) {
    if (prototype.kind === "mobile") counts.app += 1;
    else if (prototype.kind === "web" || prototype.kind === "diagram" || prototype.kind === "poster" || prototype.kind === "scene") counts[prototype.kind] += 1;
  }
  return counts;
}

export function compactCanvasTitle(title: string): string {
  const value = title.trim();
  const request = /^(?:请\s*(?:(?:帮我|给我)\s*)?|(?:帮我|给我)\s*)(?:创建|制作|设计)\s*(?:一个|一款)\s*/u;
  if (!request.test(value)) return value || "未命名画布";
  const name = value.replace(request, "").split(/[，,]/u, 1)[0]?.trim();
  return name || "未命名画布";
}

const DATE_FORMATTER = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium" });
const RELATIVE_TIME_FORMATTER = new Intl.RelativeTimeFormat("zh-CN", { numeric: "auto" });

export function canvasUpdatedLabel(value: string, now = Date.now()): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || !Number.isFinite(now)) return "";
  const elapsed = Math.max(0, now - timestamp);
  const minute = 60_000;
  const hour = minute * 60;
  const day = hour * 24;
  if (elapsed >= 7 * day) return DATE_FORMATTER.format(timestamp);
  if (elapsed < minute) return RELATIVE_TIME_FORMATTER.format(-Math.floor(elapsed / 1_000), "second");
  if (elapsed < hour) return RELATIVE_TIME_FORMATTER.format(-Math.floor(elapsed / minute), "minute");
  if (elapsed < day) return RELATIVE_TIME_FORMATTER.format(-Math.floor(elapsed / hour), "hour");
  return RELATIVE_TIME_FORMATTER.format(-Math.floor(elapsed / day), "day");
}

function favoriteIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.flatMap((id) => typeof id === "string" && id.trim() !== "" ? [id.trim()] : []))];
}

function favoritesKey(scope: string): string {
  return `canvas.home.favorites.v1:${encodeURIComponent(scope)}`;
}

export function readCanvasFavorites(scope: string): string[] {
  try {
    const saved = globalThis.localStorage.getItem(favoritesKey(scope));
    return saved === null ? [] : favoriteIds(JSON.parse(saved));
  } catch {
    return [];
  }
}

export function writeCanvasFavorites(scope: string, ids: string[]): boolean {
  try {
    globalThis.localStorage.setItem(favoritesKey(scope), JSON.stringify(favoriteIds(ids)));
    return true;
  } catch {
    return false;
  }
}

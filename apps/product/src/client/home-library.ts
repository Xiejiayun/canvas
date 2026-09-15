import type { Prototype } from "./model";

export type HomeCategory = "all" | "app" | "web" | "diagram";

export interface HomeSession {
  sessionId: string;
  title: string;
  updatedAt: string;
  prototypeCount: number;
}

export function canvasCategories(prototypes: Prototype[]): Exclude<HomeCategory, "all">[] {
  const kinds = new Set(prototypes.map((prototype) => prototype.kind));
  const categories: Exclude<HomeCategory, "all">[] = [];
  if (kinds.has("mobile")) categories.push("app");
  if (kinds.has("web")) categories.push("web");
  if (kinds.has("diagram")) categories.push("diagram");
  return categories;
}

export function compactCanvasTitle(title: string): string {
  const value = title.trim();
  const request = /^(?:请\s*(?:(?:帮我|给我)\s*)?|(?:帮我|给我)\s*)(?:创建|制作|设计)\s*(?:一个|一款)\s*/u;
  if (!request.test(value)) return value || "未命名画布";
  const name = value.replace(request, "").split(/[，,]/u, 1)[0]?.trim();
  return name || "未命名画布";
}

export function canvasUpdatedLabel(value: string, now = Date.now()): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || !Number.isFinite(now)) return "";
  const elapsed = Math.max(0, now - timestamp);
  const minute = 60_000;
  const hour = minute * 60;
  const day = hour * 24;
  if (elapsed >= 7 * day) return new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium" }).format(timestamp);
  const relative = new Intl.RelativeTimeFormat("zh-CN", { numeric: "auto" });
  if (elapsed < minute) return relative.format(-Math.floor(elapsed / 1_000), "second");
  if (elapsed < hour) return relative.format(-Math.floor(elapsed / minute), "minute");
  if (elapsed < day) return relative.format(-Math.floor(elapsed / hour), "hour");
  return relative.format(-Math.floor(elapsed / day), "day");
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

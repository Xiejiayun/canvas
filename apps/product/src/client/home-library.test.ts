import { afterEach, describe, expect, it, vi } from "vitest";
import { createBlankPrototype, createDiagramPrototype, createMobilePrototype, createWebPrototype } from "./model";
import { canvasActivityLabel, canvasCategoryCounts, canvasUpdatedLabel, compactCanvasTitle, readCanvasFavorites, writeCanvasFavorites } from "./home-library";

afterEach(() => vi.unstubAllGlobals());

describe("home canvas categories", () => {
  it("counts actual artifact kinds in a mixed canvas, excluding blank surfaces", () => {
    const anchor = { x: 0, y: 0 };
    expect(canvasCategoryCounts([
      createDiagramPrototype("diagram", "Mobile App architecture", anchor),
      createBlankPrototype("blank", "Website planning", anchor),
      createWebPrototype("web", "TODO App", anchor),
      createMobilePrototype("mobile", "Mobile screens", anchor),
      createWebPrototype("second-web", "Another page", anchor),
    ])).toEqual({ app: 1, web: 2, diagram: 1, poster: 0, scene: 0 });
    expect(canvasCategoryCounts([createDiagramPrototype("architecture", "Website architecture", anchor)])).toEqual({ app: 0, web: 0, diagram: 1, poster: 0, scene: 0 });
    expect(canvasCategoryCounts([createBlankPrototype("empty", "Mobile App", anchor)])).toEqual({ app: 0, web: 0, diagram: 0, poster: 0, scene: 0 });
    expect(canvasCategoryCounts([])).toEqual({ app: 0, web: 0, diagram: 0, poster: 0, scene: 0 });
  });
  it("includes native categories and keeps unfinished task counts distinct from artifacts", () => {
    expect(canvasCategoryCounts([{ kind: "poster" }, { kind: "scene" }])).toEqual({ app: 0, web: 0, diagram: 0, poster: 1, scene: 1 });
    expect(canvasActivityLabel({ running: 1, interrupted: 2, failed: 3 })).toBe("1 正在生成 · 2 已中断 · 3 生成失败");
    expect(canvasActivityLabel({ running: 0, interrupted: 0, failed: 0 })).toBeUndefined();
    expect(canvasActivityLabel(undefined)).toBeUndefined();
  });
});

describe("home canvas titles", () => {
  it.each([
    ["给我创建一个视频 App，我在 iOS 平台上，手机 App", "视频 App"],
    ["帮我设计一款 TODO App 的设计稿，使用绿色", "TODO App 的设计稿"],
    ["请帮我制作一个工作看板, 展示本周任务", "工作看板"],
    ["请 创建 一款 iOS 跑步 App", "iOS 跑步 App"],
    ["给我创建一个TODO App的设计稿", "TODO App的设计稿"],
  ])("compacts a creation request while retaining its useful project name: %s", (title, expected) => {
    expect(compactCanvasTitle(title)).toBe(expected);
  });

  it.each([
    "Acme, Inc. website",
    "轻计划，今天也慢慢来",
    "创建一个更好的世界",
    "设计系统 · 组件规范与交互细节 · 2026 秋季正式版本",
    "请查收，项目设计稿",
    "请设计人生",
  ])("preserves a legitimate project title: %s", (title) => {
    expect(compactCanvasTitle(title)).toBe(title);
  });

  it("trims surrounding whitespace and gives empty names a usable fallback", () => {
    expect(compactCanvasTitle("  我的画布  ")).toBe("我的画布");
    expect(compactCanvasTitle("  ")).toBe("未命名画布");
    expect(compactCanvasTitle("给我创建一个，使用绿色")).toBe("未命名画布");
  });
});

describe("home canvas update labels", () => {
  const now = new Date(2026, 8, 15, 12, 0, 0).getTime();
  const minute = 60_000;
  const day = minute * 60 * 24;
  const ago = (elapsed: number) => new Date(now - elapsed).toISOString();

  it("uses readable relative times for recent work and dates from seven days onward", () => {
    expect(canvasUpdatedLabel(ago(30_000), now)).toBe("30秒钟前");
    expect(canvasUpdatedLabel(ago(12 * minute), now)).toBe("12分钟前");
    expect(canvasUpdatedLabel(ago(3 * minute * 60), now)).toBe("3小时前");
    expect(canvasUpdatedLabel(ago(day), now)).toBe("昨天");
    expect(canvasUpdatedLabel(ago(6 * day), now)).toBe("6天前");
    expect(canvasUpdatedLabel(ago(7 * day), now)).toBe("2026年9月8日");
  });

  it("clamps clock skew to the present and omits invalid dates", () => {
    expect(canvasUpdatedLabel(ago(-day), now)).toBe("现在");
    expect(canvasUpdatedLabel(ago(0), now)).toBe("现在");
    expect(canvasUpdatedLabel("", now)).toBe("");
    expect(canvasUpdatedLabel("not a date", now)).toBe("");
    expect(canvasUpdatedLabel(ago(day), Number.NaN)).toBe("");
  });
});

describe("device-local canvas favorites", () => {
  function storage() {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
    });
    return values;
  }

  it("keeps users isolated and saves only unique, nonempty IDs", () => {
    const values = storage();
    expect(writeCanvasFavorites("google:alice/个人", ["a", "b", "a", " ", " b "])).toBe(true);
    expect(writeCanvasFavorites("google:bob", ["c"])).toBe(true);
    expect(readCanvasFavorites("google:alice/个人")).toEqual(["a", "b"]);
    expect(readCanvasFavorites("google:bob")).toEqual(["c"]);
    expect(readCanvasFavorites("local")).toEqual([]);
    expect(values.has("canvas.home.favorites.v1:google%3Aalice%2F%E4%B8%AA%E4%BA%BA")).toBe(true);
    expect(writeCanvasFavorites("google:alice/个人", [])).toBe(true);
    expect(readCanvasFavorites("google:alice/个人")).toEqual([]);
    expect(readCanvasFavorites("google:bob")).toEqual(["c"]);
  });

  it("recovers from corrupt preferences and discards malformed entries", () => {
    const values = storage();
    const key = "canvas.home.favorites.v1:local";
    for (const malformed of ["not-json", "null", '{"favorites":["a"]}']) {
      values.set(key, malformed);
      expect(readCanvasFavorites("local")).toEqual([]);
    }
    values.set(key, '["a", 1, null, {}, "", " ", "a", "b"]');
    expect(readCanvasFavorites("local")).toEqual(["a", "b"]);
  });

  it("does not report a save when storage is unavailable or rejects writes", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(readCanvasFavorites("local")).toEqual([]);
    expect(writeCanvasFavorites("local", ["a"])).toBe(false);
    vi.stubGlobal("localStorage", {
      getItem: () => { throw new Error("Storage access denied"); },
      setItem: () => { throw new Error("Quota exceeded"); },
    });
    expect(readCanvasFavorites("local")).toEqual([]);
    expect(writeCanvasFavorites("local", ["a"])).toBe(false);
  });
});

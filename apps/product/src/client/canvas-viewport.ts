import { prototypeSize, type Point, type Prototype, type Viewport } from "./model";
import { getDeviceFrame } from "@societas/prototype-artifacts/light";
import { deviceFrameSize } from "./device-frame-geometry";

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 4;
const PROTOTYPE_CHROME_HEIGHT = 42;
const PROTOTYPE_PAGE_PADDING = 14;
const PROTOTYPE_PAGE_GAP = 14;

export interface PrototypeFocusBounds extends Point {
  width: number;
  height: number;
}

export function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
}

export interface ViewportInsets {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function prototypeFocusBounds(prototype: Prototype, origin: Point): PrototypeFocusBounds {
  if ((prototype.kind === "web" || prototype.kind === "mobile") && prototype.html !== undefined) return { ...origin, y: origin.y + PROTOTYPE_CHROME_HEIGHT, ...prototypeSize(prototype) };
  if (prototype.kind !== "mobile" && prototype.kind !== "web") {
    const size = prototypeSize(prototype);
    return { x: origin.x, y: origin.y, width: size.width, height: size.height + PROTOTYPE_CHROME_HEIGHT };
  }
  const activePageIndex = Math.max(0, prototype.pages.findIndex((page) => page.id === prototype.activePageId));
  const activePage = prototype.pages[activePageIndex] ?? prototype.pages[0];
  if (activePage === undefined) {
    const size = prototypeSize(prototype);
    return { x: origin.x, y: origin.y, width: size.width, height: size.height + PROTOTYPE_CHROME_HEIGHT };
  }
  const framed = getDeviceFrame(prototype.deviceFrame) !== undefined;
  const pagePadding = framed ? 16 : PROTOTYPE_PAGE_PADDING;
  const pageGap = framed ? 32 : PROTOTYPE_PAGE_GAP;
  const precedingWidth = prototype.pages
    .slice(0, activePageIndex)
    .reduce((total, page) => total + (framed ? deviceFrameSize(page, prototype.deviceFrame).width : page.width), 0);
  const size = framed ? deviceFrameSize(activePage, prototype.deviceFrame) : activePage;
  return {
    x: origin.x + pagePadding + precedingWidth + activePageIndex * pageGap,
    y: origin.y + PROTOTYPE_CHROME_HEIGHT + pagePadding,
    width: size.width,
    height: size.height,
  };
}

export function fitViewport(prototypes: Prototype[], width: number, height: number, insets: ViewportInsets = { left: 0, top: 0, right: 0, bottom: 0 }): Viewport {
  const availableWidth = Math.max(1, width - insets.left - insets.right);
  const availableHeight = Math.max(1, height - insets.top - insets.bottom);
  if (prototypes.length === 0) return { x: insets.left + availableWidth / 2, y: insets.top + availableHeight / 2, zoom: 1 };
  const bounds = prototypes.reduce((result, prototype) => {
    const size = prototypeSize(prototype);
    return {
      left: Math.min(result.left, prototype.x),
      top: Math.min(result.top, prototype.y),
      right: Math.max(result.right, prototype.x + size.width),
      bottom: Math.max(result.bottom, prototype.y + size.height + 42),
    };
  }, { left: Number.POSITIVE_INFINITY, top: Number.POSITIVE_INFINITY, right: Number.NEGATIVE_INFINITY, bottom: Number.NEGATIVE_INFINITY });
  const contentWidth = Math.max(1, bounds.right - bounds.left);
  const contentHeight = Math.max(1, bounds.bottom - bounds.top);
  const zoom = clampZoom(Math.min((availableWidth - 120) / contentWidth, (availableHeight - 120) / contentHeight));
  return {
    zoom,
    x: insets.left + availableWidth / 2 - (bounds.left + contentWidth / 2) * zoom,
    y: insets.top + availableHeight / 2 - (bounds.top + contentHeight / 2) * zoom,
  };
}

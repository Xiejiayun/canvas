import { prototypeSize, type Prototype, type Viewport } from "./model";

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 4;

export function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
}

export interface ViewportInsets {
  left: number;
  top: number;
  right: number;
  bottom: number;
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

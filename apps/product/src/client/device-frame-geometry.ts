import { getDeviceFrame } from "@societas/prototype-artifacts/light";
import type { Size } from "./model";

export function deviceFrameInsets(id: string | undefined): { top: number; right: number; bottom: number; left: number } {
  const frame = getDeviceFrame(id);
  if (frame === undefined) return { top: 0, right: 0, bottom: 0, left: 0 };
  const vertical = frame.cutout === "home-button" ? 64 : 12;
  return { top: vertical, right: 12, bottom: vertical, left: 12 };
}

export function deviceFrameSize(viewport: Size, id: string | undefined): Size {
  const insets = deviceFrameInsets(id);
  return {
    width: viewport.width + insets.left + insets.right,
    height: viewport.height + insets.top + insets.bottom,
  };
}

import canvasIconUrl from "./canvas-icon.svg";
import focusMarkUrl from "./focus-mark.svg";

export function CanvasBrandIcon({ size = 32 }: { size?: number }) {
  return <img className="canvas-brand-icon" src={canvasIconUrl} width={size} height={size} alt="" aria-hidden="true" draggable={false} />;
}

export function CanvasFocusMark({ size = 56 }: { size?: number }) {
  return <img className="canvas-focus-mark" src={focusMarkUrl} width={size} height={size} alt="" aria-hidden="true" draggable={false} />;
}

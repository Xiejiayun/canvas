import canvasIconUrl from "./canvas-icon.svg";

export function CanvasBrandIcon({ size = 32 }: { size?: number }) {
  return <img className="canvas-brand-icon" src={canvasIconUrl} width={size} height={size} alt="" aria-hidden="true" draggable={false} />;
}

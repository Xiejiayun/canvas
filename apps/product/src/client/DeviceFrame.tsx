import { memo, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { DEVICE_FRAMES, getDeviceFrame } from "@societas/prototype-artifacts/light";
import type { Size } from "./model";
import { deviceFrameInsets, deviceFrameSize } from "./device-frame-geometry";
import "./device-frames.css";

const DEVICE_FRAME_GROUPS = [...new Set(DEVICE_FRAMES.map((item) => item.family))].map((family) => ({
  family,
  items: DEVICE_FRAMES.filter((item) => item.family === family),
}));

export const DeviceFramePicker = memo(function DeviceFramePicker({ value, onChange, disabled = false, compact = false, label = "Device frame" }: {
  value?: string;
  onChange(value: string | undefined): void;
  disabled?: boolean;
  compact?: boolean;
  label?: string;
}) {
  const device = getDeviceFrame(value);
  return <label className={`device-frame-picker nodrag nopan${compact ? " compact" : ""}`} onPointerDown={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}>
    {compact ? null : <span>{label}</span>}
    <select aria-label={label} value={device?.id ?? ""} disabled={disabled} onChange={(event) => onChange(event.target.value || undefined)}>
      <option value="">No device frame</option>
      {DEVICE_FRAME_GROUPS.map(({ family, items }) => <optgroup key={family} label={family}>
        {items.map((item) => <option key={item.id} value={item.id}>{item.label} · {item.width} × {item.height}</option>)}
      </optgroup>)}
    </select>
    {compact || device === undefined ? null : <span className="device-frame-description"><span className={`device-frame-mini ${device.cutout}`} aria-hidden="true" /><span><strong>{device.label}</strong><small>{device.width} × {device.height} pt · {device.cutout === "island" ? "Dynamic Island" : device.cutout === "notch" ? "Notch" : "Home button"}</small></span></span>}
  </label>;
});

/** The shell never changes source or scales the page's own coordinates. */
export const DeviceFrame = memo(function DeviceFrame({ deviceFrame, viewport, children }: { deviceFrame?: string; viewport: Size; children: ReactNode }) {
  const device = getDeviceFrame(deviceFrame);
  if (device === undefined) return <>{children}</>;
  const insets = deviceFrameInsets(deviceFrame);
  return <div className={`device-frame ${device.cutout}`} data-device-frame={device.id} style={{ ...deviceFrameSize(viewport, deviceFrame), padding: `${insets.top}px ${insets.right}px ${insets.bottom}px ${insets.left}px`, "--device-radius": `${device.screenRadius}px` } as CSSProperties}>
    <div className="device-frame-screen" style={viewport}>{children}</div>
    <div className="device-frame-hardware" aria-hidden="true"><span className="device-frame-camera" /><span className="device-frame-home" /><span className="device-frame-volume" /><span className="device-frame-power" /></div>
  </div>;
});

/** Fit the shell to the available space while retaining the real iframe viewport. */
export function DevicePreviewStage({ deviceFrame, viewport, children }: { deviceFrame: string; viewport: Size; children: ReactNode }) {
  const stage = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState<Size>({ width: 0, height: 0 });
  useEffect(() => {
    const element = stage.current;
    if (element === null) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const width = entry.contentRect.width;
      const height = entry.contentRect.height;
      setAvailable((current) => current.width === width && current.height === height ? current : { width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const size = deviceFrameSize(viewport, deviceFrame);
  const scale = available.width > 0 && available.height > 0 ? Math.min(1, available.width / size.width, available.height / size.height) : 0;
  return <div ref={stage} className="device-preview-stage"><div className="device-preview-fit" style={{ width: size.width * scale, height: size.height * scale, visibility: scale === 0 ? "hidden" : "visible" }}><div style={{ ...size, transform: `scale(${scale})`, transformOrigin: "top left" }}><DeviceFrame deviceFrame={deviceFrame} viewport={viewport}>{children}</DeviceFrame></div></div></div>;
}

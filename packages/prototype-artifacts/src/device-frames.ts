export interface DeviceFrame {
  readonly id: string;
  readonly label: string;
  readonly family: string;
  /** Portrait logical viewport in CSS pixels, excluding browser chrome. */
  readonly width: number;
  readonly height: number;
  readonly cutout: "island" | "notch" | "home-button";
  /** Approximate screen corner treatment for the design preview. */
  readonly screenRadius: number;
}

// Logical resolutions: https://iosref.com/res (verified 2026-09-15).
// Keep models separate even when their viewports match: selection is explicit.
export const DEVICE_FRAMES: readonly DeviceFrame[] = [
  { id: "iphone-17", label: "iPhone 17", family: "iPhone 17", width: 402, height: 874, cutout: "island", screenRadius: 55 },
  { id: "iphone-17-pro", label: "iPhone 17 Pro", family: "iPhone 17", width: 402, height: 874, cutout: "island", screenRadius: 55 },
  { id: "iphone-17-pro-max", label: "iPhone 17 Pro Max", family: "iPhone 17", width: 440, height: 956, cutout: "island", screenRadius: 55 },
  { id: "iphone-air", label: "iPhone Air", family: "iPhone 17", width: 420, height: 912, cutout: "island", screenRadius: 55 },
  { id: "iphone-17e", label: "iPhone 17e", family: "iPhone 17", width: 390, height: 844, cutout: "notch", screenRadius: 47 },
  { id: "iphone-16", label: "iPhone 16", family: "iPhone 16", width: 393, height: 852, cutout: "island", screenRadius: 54 },
  { id: "iphone-16-plus", label: "iPhone 16 Plus", family: "iPhone 16", width: 430, height: 932, cutout: "island", screenRadius: 54 },
  { id: "iphone-16-pro", label: "iPhone 16 Pro", family: "iPhone 16", width: 402, height: 874, cutout: "island", screenRadius: 55 },
  { id: "iphone-16-pro-max", label: "iPhone 16 Pro Max", family: "iPhone 16", width: 440, height: 956, cutout: "island", screenRadius: 55 },
  { id: "iphone-16e", label: "iPhone 16e", family: "iPhone 16", width: 390, height: 844, cutout: "notch", screenRadius: 47 },
  { id: "iphone-15", label: "iPhone 15", family: "iPhone 15", width: 393, height: 852, cutout: "island", screenRadius: 54 },
  { id: "iphone-15-plus", label: "iPhone 15 Plus", family: "iPhone 15", width: 430, height: 932, cutout: "island", screenRadius: 54 },
  { id: "iphone-15-pro", label: "iPhone 15 Pro", family: "iPhone 15", width: 393, height: 852, cutout: "island", screenRadius: 54 },
  { id: "iphone-15-pro-max", label: "iPhone 15 Pro Max", family: "iPhone 15", width: 430, height: 932, cutout: "island", screenRadius: 54 },
  { id: "iphone-14", label: "iPhone 14", family: "iPhone 14", width: 390, height: 844, cutout: "notch", screenRadius: 47 },
  { id: "iphone-14-plus", label: "iPhone 14 Plus", family: "iPhone 14", width: 428, height: 926, cutout: "notch", screenRadius: 47 },
  { id: "iphone-14-pro", label: "iPhone 14 Pro", family: "iPhone 14", width: 393, height: 852, cutout: "island", screenRadius: 47 },
  { id: "iphone-14-pro-max", label: "iPhone 14 Pro Max", family: "iPhone 14", width: 430, height: 932, cutout: "island", screenRadius: 47 },
  { id: "iphone-13", label: "iPhone 13", family: "iPhone 13", width: 390, height: 844, cutout: "notch", screenRadius: 47 },
  { id: "iphone-13-mini", label: "iPhone 13 mini", family: "iPhone 13", width: 375, height: 812, cutout: "notch", screenRadius: 44 },
  { id: "iphone-13-pro", label: "iPhone 13 Pro", family: "iPhone 13", width: 390, height: 844, cutout: "notch", screenRadius: 47 },
  { id: "iphone-13-pro-max", label: "iPhone 13 Pro Max", family: "iPhone 13", width: 428, height: 926, cutout: "notch", screenRadius: 47 },
  { id: "iphone-12", label: "iPhone 12", family: "iPhone 12", width: 390, height: 844, cutout: "notch", screenRadius: 47 },
  { id: "iphone-12-mini", label: "iPhone 12 mini", family: "iPhone 12", width: 375, height: 812, cutout: "notch", screenRadius: 44 },
  { id: "iphone-12-pro", label: "iPhone 12 Pro", family: "iPhone 12", width: 390, height: 844, cutout: "notch", screenRadius: 47 },
  { id: "iphone-12-pro-max", label: "iPhone 12 Pro Max", family: "iPhone 12", width: 428, height: 926, cutout: "notch", screenRadius: 47 },
  { id: "iphone-11", label: "iPhone 11", family: "iPhone 11", width: 414, height: 896, cutout: "notch", screenRadius: 41 },
  { id: "iphone-11-pro", label: "iPhone 11 Pro", family: "iPhone 11", width: 375, height: 812, cutout: "notch", screenRadius: 39 },
  { id: "iphone-11-pro-max", label: "iPhone 11 Pro Max", family: "iPhone 11", width: 414, height: 896, cutout: "notch", screenRadius: 39 },
  { id: "iphone-se-3", label: "iPhone SE (3rd generation)", family: "iPhone SE", width: 375, height: 667, cutout: "home-button", screenRadius: 0 },
  { id: "iphone-se-2", label: "iPhone SE (2nd generation)", family: "iPhone SE", width: 375, height: 667, cutout: "home-button", screenRadius: 0 },
  { id: "iphone-xr", label: "iPhone XR", family: "iPhone X", width: 414, height: 896, cutout: "notch", screenRadius: 41 },
  { id: "iphone-xs", label: "iPhone XS", family: "iPhone X", width: 375, height: 812, cutout: "notch", screenRadius: 39 },
  { id: "iphone-xs-max", label: "iPhone XS Max", family: "iPhone X", width: 414, height: 896, cutout: "notch", screenRadius: 39 },
  { id: "iphone-x", label: "iPhone X", family: "iPhone X", width: 375, height: 812, cutout: "notch", screenRadius: 39 },
];

export function getDeviceFrame(id: string | undefined): DeviceFrame | undefined {
  return id === undefined ? undefined : DEVICE_FRAMES.find((frame) => frame.id === id);
}

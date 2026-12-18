import type { NativeContentInspection } from '@societas/browser-protocol';

/** Compare actual exports with the same page/view rendered without authored objects.
 * This detects blank/off-canvas output, not composition, contrast or semantic quality. */
export async function inspectNativeContent(rendered: Uint8Array, empty: Uint8Array): Promise<NativeContentInspection> {
  const renderedBlobBytes = new Uint8Array(rendered.byteLength);
  renderedBlobBytes.set(rendered);
  const image = await createImageBitmap(new Blob([renderedBlobBytes], { type: 'image/png' }));
  let baseline: ImageBitmap | undefined;
  try {
    const emptyBlobBytes = new Uint8Array(empty.byteLength);
    emptyBlobBytes.set(empty);
    baseline = await createImageBitmap(new Blob([emptyBlobBytes], { type: 'image/png' }));
    const { width, height } = image;
    if (width !== baseline.width || height !== baseline.height || width * height > 16_000_000) throw new Error('Content inspection dimensions are invalid.');
    // Keep comparison buffers bounded even for the maximum-size Poster export.
    const tileHeight = Math.min(height, 64);
    const canvas = new OffscreenCanvas(width, tileHeight), context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Content inspection is unavailable.');
    let visiblePixels = 0;
    for (let y = 0; y < height; y += tileHeight) {
      const rows = Math.min(tileHeight, height - y);
      context.clearRect(0, 0, width, tileHeight); context.drawImage(image, 0, y, width, rows, 0, 0, width, rows);
      const actual = context.getImageData(0, 0, width, rows).data;
      context.clearRect(0, 0, width, tileHeight); context.drawImage(baseline, 0, y, width, rows, 0, 0, width, rows);
      const background = context.getImageData(0, 0, width, rows).data;
      const actual32 = new Uint32Array(actual.buffer, actual.byteOffset, actual.byteLength >>> 2);
      const background32 = new Uint32Array(background.buffer, background.byteOffset, background.byteLength >>> 2);
      for (let px = 0; px < actual32.length; px++) {
        // Fast 32-bit exact skip for untouched background pixels
        if (actual32[px] === background32[px]) continue;
        const at = px << 2;
        const aA = actual[at + 3]!, bA = background[at + 3]!;
        if (Math.abs(aA - bA) > 4) {
          visiblePixels++;
          continue;
        }
        if (aA === 0 && bA === 0) continue;
        // Compare premultiplied RGB: |actual * (aA/255) - bg * (bA/255)| > 4 <=> |actual * aA - bg * bA| > 1020
        if (
          Math.abs(actual[at]! * aA - background[at]! * bA) > 1020 ||
          Math.abs(actual[at + 1]! * aA - background[at + 1]! * bA) > 1020 ||
          Math.abs(actual[at + 2]! * aA - background[at + 2]! * bA) > 1020
        ) {
          visiblePixels++;
        }
      }
    }
    return { visiblePixels, totalPixels: width * height };
  } finally { image.close(); baseline?.close(); }
}

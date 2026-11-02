import type { NativeContentInspection } from '@societas/browser-protocol';

/** Compare actual exports with the same page/view rendered without authored objects.
 * This detects blank/off-canvas output, not composition, contrast or semantic quality. */
export async function inspectNativeContent(rendered: Uint8Array, empty: Uint8Array): Promise<NativeContentInspection> {
  const image = await createImageBitmap(new Blob([Uint8Array.from(rendered)], { type: 'image/png' }));
  let baseline: ImageBitmap | undefined;
  try {
    baseline = await createImageBitmap(new Blob([Uint8Array.from(empty)], { type: 'image/png' }));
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
      for (let at = 0; at < actual.length; at += 4) {
        // Ignore transparent RGB and tiny encoder/antialiasing differences.
        const alpha = actual[at + 3]! / 255, baselineAlpha = background[at + 3]! / 255;
        let different = Math.abs(actual[at + 3]! - background[at + 3]!) > 4;
        for (let channel = 0; channel < 3 && !different; channel++) different = Math.abs(actual[at + channel]! * alpha - background[at + channel]! * baselineAlpha) > 4;
        if (different) visiblePixels++;
      }
    }
    return { visiblePixels, totalPixels: width * height };
  } finally { image.close(); baseline?.close(); }
}

export interface GenerationImageAttachment {
  revisionId: string;
  name: string;
  role: "reference" | "asset";
  mediaType: "image/png" | "image/jpeg" | "image/webp";
  base64: string;
  width: number;
  height: number;
}
export type GenerationImageReference = Pick<GenerationImageAttachment, "revisionId" | "name" | "role">;
export const generationImageReferences = (images: readonly GenerationImageAttachment[]): GenerationImageReference[] => images.map(({ revisionId, name, role }) => ({ revisionId, name, role }));
export const generationImageBytes = (image: GenerationImageAttachment): number => image.base64.length * 3 / 4 - (image.base64.endsWith("==") ? 2 : image.base64.endsWith("=") ? 1 : 0);

export function generationImageFile(image: GenerationImageAttachment): File {
  return new File([Uint8Array.from(atob(image.base64), character => character.charCodeAt(0))], image.name, { type: image.mediaType });
}

/** Normalize once before upload so the model and exported App use the same real pixels. */
export async function prepareGenerationImage(file: File, role: GenerationImageAttachment["role"]): Promise<GenerationImageAttachment> {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size < 1 || file.size > 20_000_000) throw new Error("Choose a PNG, JPEG or WebP image smaller than 20 MB.");
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    let width = Math.max(1, Math.round(bitmap.width * scale)), height = Math.max(1, Math.round(bitmap.height * scale));
    let blob: Blob = file;
    const limit = role === "reference" && file.type === "image/png" ? 2 * 1024 * 1024 : 250 * 1024;
    if (scale < 1 || file.size > limit) {
      const canvas = document.createElement("canvas"), context = canvas.getContext("2d");
      if (context === null) throw new Error("This browser could not prepare the image.");
      for (let attempt = 0; attempt < 6; attempt++) {
        canvas.width = width; canvas.height = height;
        if (file.type !== "image/png") { context.fillStyle = "#fff"; context.fillRect(0, 0, width, height); }
        context.drawImage(bitmap, 0, 0, width, height);
        const type = role === "reference" && file.type === "image/png" && attempt === 0 ? "image/png" : file.type === "image/png" ? "image/webp" : "image/jpeg";
        blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value === null ? reject(new Error("Image preparation failed.")) : resolve(value), type, .88));
        if (blob.size <= (type === "image/png" ? limit : 250 * 1024)) break;
        width = Math.max(1, Math.round(width * .8)); height = Math.max(1, Math.round(height * .8));
      }
      if (blob.size > (blob.type === "image/png" ? limit : 250 * 1024)) throw new Error("This image is too large after optimization. Choose a smaller image.");
      width = canvas.width; height = canvas.height;
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let index = 0; index < bytes.length; index += 32_768) binary += String.fromCharCode(...bytes.subarray(index, index + 32_768));
    return { revisionId: `local-image:${crypto.randomUUID()}`, name: file.name.slice(0,240) || "Attached image", role,
      mediaType: blob.type as GenerationImageAttachment["mediaType"], base64: btoa(binary), width, height };
  } finally { bitmap.close(); }
}

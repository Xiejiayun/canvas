import { parsePrototypeGenerationImages, parsePrototypeGenerationImageReferences as parseGenerationImageReferences, type ParsePrototypeGenerationImagesOptions, type PrototypeGenerationImage, type PrototypeGenerationImageReference } from "./generation-images.js";
export { parseGenerationImageReferences };

export type GenerationImageReference = PrototypeGenerationImageReference;
export interface GenerationImageReader {
  readGenerationImage(projectId: string, revisionId: string, actorId: string): Promise<Omit<PrototypeGenerationImage, "name" | "role"> | undefined>;
}

export async function resolveGenerationImages(reader: GenerationImageReader | undefined, projectId: string, actorId: string | undefined, raw: unknown, options?: ParsePrototypeGenerationImagesOptions): Promise<PrototypeGenerationImage[]> {
  const references = parseGenerationImageReferences(raw);
  if (references.length === 0) return [];
  if (reader === undefined || actorId === undefined) throw new Error("Image references require an authenticated project image store.");
  const images: PrototypeGenerationImage[] = [];
  let total = 0;
  const maxTotalBytes = options?.maxTotalBytes ?? 6 * 1024 * 1024;
  for (const reference of references) {
    const image = await reader.readGenerationImage(projectId, reference.revisionId, actorId);
    if (image === undefined || image.revisionId !== reference.revisionId) throw new Error(`Image reference ${reference.name} is unavailable in this project.`);
    total += Buffer.from(image.base64, "base64").length;
    if (total > maxTotalBytes) throw new Error("Attached images exceed the 6 MiB total limit.");
    images.push({ ...image, name: reference.name, role: reference.role });
  }
  return parsePrototypeGenerationImages(images, options);
}

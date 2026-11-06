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

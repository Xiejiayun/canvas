import { createContext } from "react";
import type { UiPrototype } from "./model";

export type HtmlAppSource = NonNullable<UiPrototype["html"]>;
export interface HtmlAppContentState { pagePath: string; ids: string[]; selectedId?: string }
export interface HtmlAppEditFrame {
  send(message: Record<string, unknown>): void;
  preserveSource(source: HtmlAppSource): void;
}
export const HtmlAppEditingContext = createContext<{
  prototypeId?: string;
  content?: HtmlAppContentState;
  register(prototypeId: string, frame: HtmlAppEditFrame): () => void;
  receive(prototypeId: string, content: HtmlAppContentState): void;
  send(message: Record<string, unknown>): void;
  preserveSource(source: HtmlAppSource): void;
} | undefined>(undefined);

export function htmlAppSourceKey(source: Pick<HtmlAppSource, "entrypoint" | "files">): string {
  return JSON.stringify([source.entrypoint, source.files]);
}

import { createContext } from "react";
import type { HtmlLiveComputedStyle, HtmlLiveEditableElement } from "@societas/prototype-artifacts";
import type { UiPrototype } from "./model";

export type HtmlAppSource = NonNullable<UiPrototype["html"]>;
export interface HtmlAppContentPatch {
  id: string;
  text?: string;
  styles?: Partial<Record<"color" | "backgroundColor" | "fontSize" | "textAlign" | "fontWeight", string>>;
}
export interface HtmlAppContentState {
  pagePath: string;
  ids: string[];
  selectedId?: string;
  selectedElement?: HtmlLiveEditableElement;
  computedStyles?: Record<string, HtmlLiveComputedStyle>;
  elements?: HtmlLiveEditableElement[];
}
export interface HtmlAppEditFrame {
  send(message: Record<string, unknown>): void;
  preserveSource(source: HtmlAppSource): void;
}
export interface HtmlAppEditingActions {
  prototypeId?: string;
  register(prototypeId: string, frame: HtmlAppEditFrame): () => void;
  receive(prototypeId: string, content: HtmlAppContentState): void;
  reconcile?(prototypeId: string): void;
  send(message: Record<string, unknown>): void;
  preserveSource(source: HtmlAppSource): void;
}
export const HtmlAppEditingActionsContext = createContext<HtmlAppEditingActions | undefined>(undefined);
export const HtmlAppEditingContentContext = createContext<HtmlAppContentState | undefined>(undefined);
export const HtmlAppEditingContext = createContext<(HtmlAppEditingActions & {
  content?: HtmlAppContentState;
}) | undefined>(undefined);

export function htmlAppSourceKey(source: Pick<HtmlAppSource, "entrypoint" | "files">): string {
  return JSON.stringify([source.entrypoint, source.files]);
}

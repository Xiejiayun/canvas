import { isNativePrototype, isHistoricalPrototype, type Prototype } from "./model";

export interface WorkflowNativeTarget {
  boardId: string;
  placementId: string;
  artifactId: string;
  revisionId: string;
  title: string;
  kind: "poster" | "scene";
  version: number;
  editable: boolean;
  pages: Array<{ id: string; name: string }>;
  objects: Array<{ id: string; name: string; locked: boolean }>;
}

/** Options describe saved versions only. Unsaved editor state never becomes a Workflow base. */
export function workflowNativeTargets(boardId: string | undefined, prototypes: readonly Prototype[]): WorkflowNativeTarget[] {
  if (boardId === undefined) return [];
  return prototypes.flatMap(prototype => {
    if (!isNativePrototype(prototype) || prototype.artifactRevisionId === undefined
      || prototype.boardElementId === undefined || prototype.placementIdentityUnresolved) return [];
    const common = {
      boardId, placementId: prototype.boardElementId, artifactId: prototype.artifactId,
      revisionId: prototype.artifactRevisionId, title: prototype.title, kind: prototype.kind, version: prototype.version,
      editable: !prototype.locked && !isHistoricalPrototype(prototype) && prototype.artifactHeadRevisionId === prototype.artifactRevisionId,
    };
    if (prototype.kind === "poster") {
      const scene = prototype.document.content.scene;
      return [{ ...common, pages: scene.pageOrder.flatMap(id => scene.pages[id] ? [{ id, name: scene.pages[id].name }] : []),
        objects: Object.entries(scene.elements).map(([id, element]) => ({ id, name: element.name, locked: element.locked })) }];
    }
    return [{ ...common, pages: [], objects: Object.entries(prototype.document.content.scene.nodes).map(([id, node]) => ({ id, name: node.name, locked: node.locked })) }];
  });
}

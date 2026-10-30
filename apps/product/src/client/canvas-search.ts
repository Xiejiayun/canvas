import type { CanvasFrame, Prototype } from "./model";

export type CanvasSearchResultKind = "frame" | "surface" | "page" | "object";

export interface CanvasSearchResult {
  id: string;
  kind: CanvasSearchResultKind;
  title: string;
  detail: string;
  prototypeId?: string;
  frameId?: string;
  pageId?: string;
  objectId?: string;
  bookmarked: boolean;
  searchText: string;
}

function normalized(value: string): string {
  return value.normalize("NFKD").toLocaleLowerCase().replaceAll(/\p{Diacritic}/gu, "").replaceAll(/\s+/gu, " ").trim();
}

function result(input: Omit<CanvasSearchResult, "searchText">, aliases: string[] = []): CanvasSearchResult {
  return { ...input, searchText: normalized([input.title, input.detail, ...aliases].join(" ")) };
}

export function buildCanvasSearchIndex(prototypes: Prototype[], frames: CanvasFrame[]): CanvasSearchResult[] {
  const frameById = new Map(frames.map((frame) => [frame.id, frame]));
  const index: CanvasSearchResult[] = frames.map((frame) => result({
    id: `frame:${frame.id}`,
    kind: "frame",
    title: frame.name,
    detail: `${frame.childElementIds.length} surfaces${frame.collapsed ? " · collapsed" : ""}`,
    frameId: frame.id,
    bookmarked: frame.bookmarked,
  }, ["frame group section"]));
  for (const prototype of prototypes) {
    const frame = prototype.frameId === undefined ? undefined : frameById.get(prototype.frameId);
    index.push(result({
      id: `surface:${prototype.id}`,
      kind: "surface",
      title: prototype.title,
      detail: `${prototype.kind} · v${prototype.version}${frame === undefined ? "" : ` · ${frame.name}`}`,
      prototypeId: prototype.id,
      ...(prototype.frameId === undefined ? {} : { frameId: prototype.frameId }),
      bookmarked: prototype.bookmarked === true,
    }, [prototype.variantModelRoute?.displayName ?? "", "artifact prototype surface"]));
    if (prototype.kind === "mobile" || prototype.kind === "web") {
      for (const page of prototype.pages) {
        index.push(result({
          id: `page:${prototype.id}:${page.id}`,
          kind: "page",
          title: page.name,
          detail: `${prototype.title} · page`,
          prototypeId: prototype.id,
          ...(prototype.frameId === undefined ? {} : { frameId: prototype.frameId }),
          pageId: page.id,
          bookmarked: false,
        }, [prototype.title, prototype.kind]));
        for (const node of page.nodes) {
          index.push(result({
            id: `object:${prototype.id}:${page.id}:${node.id}`,
            kind: "object",
            title: node.text ?? node.alt ?? node.label,
            detail: `${prototype.title} · ${page.name} · ${node.kind}`,
            prototypeId: prototype.id,
            ...(prototype.frameId === undefined ? {} : { frameId: prototype.frameId }),
            pageId: page.id,
            objectId: node.id,
            bookmarked: false,
          }, [node.label, node.alt ?? "", node.controlType ?? "", node.kind]));
        }
      }
    } else if (prototype.kind === "diagram") {
      for (const node of prototype.nodes) {
        index.push(result({
          id: `object:${prototype.id}:${node.id}`,
          kind: "object",
          title: node.label,
          detail: `${prototype.title} · ${node.semanticType}`,
          prototypeId: prototype.id,
          ...(prototype.frameId === undefined ? {} : { frameId: prototype.frameId }),
          objectId: node.id,
          bookmarked: false,
        }, [node.semanticType, prototype.diagramType]));
      }
      for (const edge of prototype.edges) {
        if (edge.label === undefined) continue;
        index.push(result({
          id: `object:${prototype.id}:${edge.id}`,
          kind: "object",
          title: edge.label,
          detail: `${prototype.title} · ${edge.kind} edge`,
          prototypeId: prototype.id,
          ...(prototype.frameId === undefined ? {} : { frameId: prototype.frameId }),
          objectId: edge.id,
          bookmarked: false,
        }));
      }
    } else if (prototype.kind === "blank") {
      for (const node of prototype.nodes) {
        index.push(result({
          id: `object:${prototype.id}:${node.id}`,
          kind: "object",
          title: node.text ?? node.alt ?? node.label,
          detail: `${prototype.title} · ${node.kind}`,
          prototypeId: prototype.id,
          ...(prototype.frameId === undefined ? {} : { frameId: prototype.frameId }),
          objectId: node.id,
          bookmarked: false,
        }, [node.label, node.alt ?? "", node.kind]));
      }
    }
  }
  return index;
}

export function searchCanvas(index: readonly CanvasSearchResult[], query: string, limit = 50): CanvasSearchResult[] {
  const needle = normalized(query);
  if (needle.length === 0) return [];
  const tokens = needle.split(" ");
  return index
    .filter((candidate) => tokens.every((token) => candidate.searchText.includes(token)))
    .map((candidate) => {
      const title = normalized(candidate.title);
      const score = title === needle ? 0 : title.startsWith(needle) ? 1 : title.includes(needle) ? 2 : 3;
      return { candidate, score: score - (candidate.bookmarked ? 0.25 : 0) };
    })
    .sort((left, right) => left.score - right.score || left.candidate.title.localeCompare(right.candidate.title) || left.candidate.id.localeCompare(right.candidate.id))
    .slice(0, Math.max(0, limit))
    .map(({ candidate }) => candidate);
}

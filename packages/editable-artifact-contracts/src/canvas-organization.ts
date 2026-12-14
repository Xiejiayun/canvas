import type { BoardDocument, BoardElement, BoardOperation, ISODateTime } from "@societas/board-schema";

function rejection(statusCode: number, code: string, message: string) {
  return { statusCode, code, message };
}

interface CanvasOrganizationBase {
  idempotencyKey: string;
  expectedBoardRevision: number;
  clientTimestamp: ISODateTime;
}

type CanvasOrganizationInput = CanvasOrganizationBase & (
  | {
      action: "create_frame";
      name: string;
      frame: { x: number; y: number; width: number; height: number };
      children: Array<{ elementId: string; x: number; y: number }>;
    }
  | { action: "update_frame"; frameId: string; fields: { name?: string; collapsed?: boolean; bookmarked?: boolean } }
  | { action: "set_bookmark"; elementId: string; bookmarked: boolean }
  | { action: "move_element"; elementId: string; frameId?: string; x: number; y: number; frameWidth?: number; frameHeight?: number }
  | { action: "move_frame"; frameId: string; x: number; y: number }
  | { action: "delete_frame"; frameId: string; children: Array<{ elementId: string; x: number; y: number }> }
);

export function isEditablePlacement(element: BoardElement): element is Extract<BoardElement, { type: "ui" | "diagram" | "poster" | "model3d" }> {
  return element.type === "ui" || element.type === "diagram" || element.type === "poster" || element.type === "model3d";
}

export function closedObject(value: unknown, allowedKeys: readonly string[]): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  return Object.keys(record).every((key) => allowedKeys.includes(key)) ? record : undefined;
}

export function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

export function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function safeInteger(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : undefined;
}

function canonicalTimestamp(value: unknown): ISODateTime | undefined {
  if (typeof value !== "string") return undefined;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value ? value as ISODateTime : undefined;
}

function elementPlacements(value: unknown, maximum = 64, allowEmpty = false): Array<{ elementId: string; x: number; y: number }> | undefined {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0) || value.length > maximum) return undefined;
  const placements: Array<{ elementId: string; x: number; y: number }> = [];
  const ids = new Set<string>();
  for (const candidate of value) {
    const item = closedObject(candidate, ["elementId", "x", "y"]);
    const elementId = nonEmptyString(item?.["elementId"]);
    const x = finiteNumber(item?.["x"]);
    const y = finiteNumber(item?.["y"]);
    if (item === undefined || elementId === undefined || x === undefined || y === undefined || ids.has(elementId)) return undefined;
    ids.add(elementId);
    placements.push({ elementId, x, y });
  }
  return placements;
}

export function canvasOrganizationInput(value: unknown): CanvasOrganizationInput | undefined {
  const common = closedObject(value, [
    "action", "idempotencyKey", "expectedBoardRevision", "clientTimestamp", "name", "frame", "children",
    "frameId", "fields", "elementId", "bookmarked", "x", "y", "frameWidth", "frameHeight",
  ]);
  const action = common?.["action"];
  const idempotencyKey = nonEmptyString(common?.["idempotencyKey"]);
  const expectedBoardRevision = safeInteger(common?.["expectedBoardRevision"]);
  const clientTimestamp = canonicalTimestamp(common?.["clientTimestamp"]);
  if (common === undefined || idempotencyKey === undefined || expectedBoardRevision === undefined || clientTimestamp === undefined) return undefined;
  const base = { idempotencyKey, expectedBoardRevision, clientTimestamp };
  if (action === "create_frame") {
    const name = nonEmptyString(common["name"]);
    const frame = closedObject(common["frame"], ["x", "y", "width", "height"]);
    const x = finiteNumber(frame?.["x"]);
    const y = finiteNumber(frame?.["y"]);
    const width = finiteNumber(frame?.["width"]);
    const height = finiteNumber(frame?.["height"]);
    const children = elementPlacements(common["children"], 32);
    if (name === undefined || name.length > 120 || x === undefined || y === undefined || width === undefined || height === undefined || width < 240 || height < 120 || children === undefined) return undefined;
    return { ...base, action, name, frame: { x, y, width, height }, children };
  }
  if (action === "update_frame") {
    const frameId = nonEmptyString(common["frameId"]);
    const fields = closedObject(common["fields"], ["name", "collapsed", "bookmarked"]);
    const name = fields?.["name"] === undefined ? undefined : nonEmptyString(fields["name"]);
    const collapsed = fields?.["collapsed"];
    const bookmarked = fields?.["bookmarked"];
    if (
      frameId === undefined
      || fields === undefined
      || Object.keys(fields).length === 0
      || (fields["name"] !== undefined && (name === undefined || name.length > 120))
      || (collapsed !== undefined && typeof collapsed !== "boolean")
      || (bookmarked !== undefined && typeof bookmarked !== "boolean")
    ) return undefined;
    return { ...base, action, frameId, fields: { ...(name === undefined ? {} : { name }), ...(collapsed === undefined ? {} : { collapsed }), ...(bookmarked === undefined ? {} : { bookmarked }) } };
  }
  if (action === "set_bookmark") {
    const elementId = nonEmptyString(common["elementId"]);
    if (elementId === undefined || typeof common["bookmarked"] !== "boolean") return undefined;
    return { ...base, action, elementId, bookmarked: common["bookmarked"] };
  }
  if (action === "move_element") {
    const elementId = nonEmptyString(common["elementId"]);
    const frameId = common["frameId"] === undefined ? undefined : nonEmptyString(common["frameId"]);
    const x = finiteNumber(common["x"]);
    const y = finiteNumber(common["y"]);
    const frameWidth = common["frameWidth"] === undefined ? undefined : finiteNumber(common["frameWidth"]);
    const frameHeight = common["frameHeight"] === undefined ? undefined : finiteNumber(common["frameHeight"]);
    if (elementId === undefined || (common["frameId"] !== undefined && frameId === undefined) || x === undefined || y === undefined || (frameWidth !== undefined && frameWidth < 240) || (frameHeight !== undefined && frameHeight < 120)) return undefined;
    return { ...base, action, elementId, ...(frameId === undefined ? {} : { frameId }), x, y, ...(frameWidth === undefined ? {} : { frameWidth }), ...(frameHeight === undefined ? {} : { frameHeight }) };
  }
  if (action === "move_frame") {
    const frameId = nonEmptyString(common["frameId"]);
    const x = finiteNumber(common["x"]);
    const y = finiteNumber(common["y"]);
    return frameId === undefined || x === undefined || y === undefined ? undefined : { ...base, action, frameId, x, y };
  }
  if (action === "delete_frame") {
    const frameId = nonEmptyString(common["frameId"]);
    const children = elementPlacements(common["children"], 64, true);
    return frameId === undefined || children === undefined ? undefined : { ...base, action, frameId, children };
  }
  return undefined;
}

export function canvasOrganizationOperations(
  key: string,
  input: CanvasOrganizationInput,
): { operations: BoardOperation[]; frameId?: string } {
  const operationId = (suffix: string) => `operation:${key}:${suffix}`;
  const transform = (x: number, y: number) => ({ x, y, scaleX: 1, scaleY: 1, rotation: 0 });
  if (input.action === "create_frame") {
    const frameId = `canvas-frame:${key}`;
    return {
      frameId,
      operations: [{
        operationId: operationId("create-frame"),
        schemaVersion: 1,
        type: "createElement",
        element: {
          id: frameId,
          type: "frame",
          schemaVersion: 1,
          transform: transform(input.frame.x, input.frame.y),
          opacity: 1,
          visible: true,
          locked: false,
          name: input.name,
          width: input.frame.width,
          height: input.frame.height,
          clipContent: false,
          collapsed: false,
        },
      }, {
        operationId: operationId("place-children"),
        schemaVersion: 1,
        type: "transformElements",
        transforms: input.children.map((child) => ({ elementId: child.elementId, transform: transform(child.x, child.y) })),
      }, {
        operationId: operationId("parent-children"),
        schemaVersion: 1,
        type: "reparentElements",
        moves: input.children.map((child, index) => ({ elementId: child.elementId, newParentId: frameId, index })),
      }],
    };
  }
  if (input.action === "update_frame") {
    return { operations: [{
      operationId: operationId("update-frame"),
      schemaVersion: 1,
      type: "updateElementFields",
      elementId: input.frameId,
      fields: structuredClone(input.fields),
    }], frameId: input.frameId };
  }
  if (input.action === "set_bookmark") {
    return { operations: [{
      operationId: operationId("set-bookmark"),
      schemaVersion: 1,
      type: "updateElementFields",
      elementId: input.elementId,
      fields: { bookmarked: input.bookmarked },
    }] };
  }
  if (input.action === "move_element") {
    const operations: BoardOperation[] = [{
      operationId: operationId("move-element"),
      schemaVersion: 1,
      type: "transformElements",
      transforms: [{ elementId: input.elementId, transform: transform(input.x, input.y) }],
    }, {
      operationId: operationId("reparent-element"),
      schemaVersion: 1,
      type: "reparentElements",
      moves: [{ elementId: input.elementId, ...(input.frameId === undefined ? {} : { newParentId: input.frameId }) }],
    }];
    if (input.frameId !== undefined && (input.frameWidth !== undefined || input.frameHeight !== undefined)) {
      operations.push({
        operationId: operationId("resize-frame"),
        schemaVersion: 1,
        type: "updateElementFields",
        elementId: input.frameId,
        fields: { ...(input.frameWidth === undefined ? {} : { width: input.frameWidth }), ...(input.frameHeight === undefined ? {} : { height: input.frameHeight }) },
      });
    }
    return { operations, ...(input.frameId === undefined ? {} : { frameId: input.frameId }) };
  }
  if (input.action === "move_frame") {
    return { operations: [{
      operationId: operationId("move-frame"),
      schemaVersion: 1,
      type: "transformElements",
      transforms: [{ elementId: input.frameId, transform: transform(input.x, input.y) }],
    }], frameId: input.frameId };
  }
  const operations: BoardOperation[] = [];
  if (input.children.length > 0) {
    operations.push({
      operationId: operationId("unplace-children"),
      schemaVersion: 1,
      type: "transformElements",
      transforms: input.children.map((child) => ({ elementId: child.elementId, transform: transform(child.x, child.y) })),
    }, {
      operationId: operationId("unparent-children"),
      schemaVersion: 1,
      type: "reparentElements",
      moves: input.children.map((child, index) => ({ elementId: child.elementId, index })),
    });
  }
  operations.push({
    operationId: operationId("delete-frame"),
    schemaVersion: 1,
    type: "deleteElements",
    elementIds: [input.frameId],
  });
  return { operations, frameId: input.frameId };
}

export function canvasOrganizationStateRejection(
  document: BoardDocument,
  input: CanvasOrganizationInput,
  derivedFrameId: string | undefined,
): ReturnType<typeof rejection> | undefined {
  if (document.boardRevision !== input.expectedBoardRevision) return undefined;
  const element = (elementId: string) => document.elements[elementId];
  const frame = (frameId: string) => {
    const candidate = element(frameId);
    return candidate?.type === "frame" ? candidate : undefined;
  };
  if (input.action === "create_frame") {
    if (derivedFrameId !== undefined && element(derivedFrameId) !== undefined) {
      return rejection(409, "canvas_frame_exists", "The derived Frame already exists.");
    }
    if (input.children.some((child) => {
      const candidate = element(child.elementId);
      return candidate === undefined || !isEditablePlacement(candidate) || candidate.parentId !== undefined;
    })) return rejection(409, "canvas_frame_members_invalid", "Only root Canvas artifacts can be placed into a new Frame.");
    return undefined;
  }
  if (input.action === "update_frame" || input.action === "move_frame") {
    return frame(input.frameId) === undefined ? rejection(404, "canvas_frame_not_found", "Frame was not found.") : undefined;
  }
  if (input.action === "set_bookmark") {
    const candidate = element(input.elementId);
    return candidate === undefined || (!isEditablePlacement(candidate) && candidate.type !== "frame")
      ? rejection(404, "canvas_bookmark_target_not_found", "Bookmark target was not found.")
      : undefined;
  }
  if (input.action === "move_element") {
    const candidate = element(input.elementId);
    if (candidate === undefined || !isEditablePlacement(candidate)) {
      return rejection(404, "canvas_element_not_found", "Canvas artifact was not found.");
    }
    if (input.frameId !== undefined && frame(input.frameId) === undefined) {
      return rejection(404, "canvas_frame_not_found", "Destination Frame was not found.");
    }
    return undefined;
  }
  const existingFrame = frame(input.frameId);
  if (existingFrame === undefined) return rejection(404, "canvas_frame_not_found", "Frame was not found.");
  const expectedChildren = document.orderByParent[input.frameId] ?? [];
  if (
    expectedChildren.length !== input.children.length
    || expectedChildren.some((elementId, index) => input.children[index]?.elementId !== elementId)
  ) return rejection(409, "canvas_frame_members_changed", "Frame members changed before deletion.");
  return undefined;
}

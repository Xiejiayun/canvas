// Compile-time assertions (no runtime body). Verifies NewElementInput is a
// DISTRIBUTIVE omit: each element variant keeps its own payload instead of the
// union collapsing to common fields, and the server-owned metadata
// (elementRevision/createdBy/updatedBy) is stripped from client input.
//
// This file only needs to type-check under tsc; the runtime test keeps the file
// in the test glob and asserts nothing beyond compilation.

import { test } from "node:test";
import type {
  NewElementInput,
  ShapeElement,
  FrameElement,
  UnknownElement,
} from "@societas/board-schema";

type Expect<T extends true> = T;
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;

// Extract the shape variant from the (distributed) input union.
type ShapeInput = Extract<NewElementInput, { type: "shape" }>;
type FrameInput = Extract<NewElementInput, { type: "frame" }>;
type UnknownInput = Extract<NewElementInput, { type: "unknown" }>;

// Server-owned fields must be absent from client input.
export type _NoRevision = Expect<Equal<"elementRevision" extends keyof ShapeInput ? true : false, false>>;
export type _NoCreatedBy = Expect<Equal<"createdBy" extends keyof ShapeInput ? true : false, false>>;
export type _NoUpdatedBy = Expect<Equal<"updatedBy" extends keyof ShapeInput ? true : false, false>>;

// Per-variant payload must survive the distributive omit.
export type _ShapeKeepsShape = Expect<Equal<ShapeInput["shape"], ShapeElement["shape"]>>;
export type _ShapeKeepsWidth = Expect<Equal<ShapeInput["width"], number>>;
export type _FrameKeepsClip = Expect<Equal<FrameInput["clipContent"], FrameElement["clipContent"]>>;
export type _UnknownKeepsRaw = Expect<Equal<UnknownInput["raw"], UnknownElement["raw"]>>;

// A non-distributive Omit<Union, K> would drop these per-variant fields, so if
// any assertion above were false this file would fail to compile.

test("NewElementInput is a distributive omit (compile-time)", () => {
  // The assertions live in the type system; reaching here means tsc accepted them.
});

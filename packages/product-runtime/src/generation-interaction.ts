export type GenerationInteractionRequest =
  | { kind: "question"; question: string; choices?: string[]; allowFreeform?: boolean }
  | { kind: "permission"; toolName: string; description: string; details?: string };

export type GenerationInteraction = GenerationInteractionRequest & { id: string; expiresAt?: string };

export type GenerationInteractionResponse =
  | { kind: "answer"; answer: string; wasFreeform: boolean }
  | { kind: "permission"; approved: boolean }
  | { kind: "cancel" };

export type GenerationInteractionHandler = (request: GenerationInteractionRequest) => Promise<GenerationInteractionResponse>;

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError("Generation interaction is malformed.");
  return value as Record<string, unknown>;
}

function text(value: unknown, maximum: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > maximum) throw new TypeError("Generation interaction text is invalid.");
  return value;
}

export function parseGenerationInteractionRequest(value: unknown): GenerationInteractionRequest {
  const input = record(value);
  if (input["kind"] === "question") {
    const question = text(input["question"], 4_000);
    const rawChoices = input["choices"];
    if (rawChoices !== undefined && (!Array.isArray(rawChoices) || rawChoices.length > 20)) throw new TypeError("Generation question choices are invalid.");
    const choices = rawChoices === undefined || (rawChoices as unknown[]).length === 0 ? undefined : (rawChoices as unknown[]).map((choice) => text(choice, 1_000));
    if (choices !== undefined && new Set(choices).size !== choices.length) throw new TypeError("Generation question choices must be unique.");
    if (input["allowFreeform"] !== undefined && typeof input["allowFreeform"] !== "boolean") throw new TypeError("Generation question input mode is invalid.");
    if (input["allowFreeform"] === false && choices === undefined) throw new TypeError("A question must allow an answer.");
    return { kind: "question", question, ...(choices === undefined ? {} : { choices }), ...(input["allowFreeform"] === undefined ? {} : { allowFreeform: input["allowFreeform"] as boolean }) };
  }
  if (input["kind"] === "permission") return {
    kind: "permission", toolName: text(input["toolName"], 200), description: text(input["description"], 4_000),
    ...(input["details"] === undefined ? {} : { details: text(input["details"], 12_000) }),
  };
  throw new TypeError("Generation interaction kind is invalid.");
}

export function parseGenerationInteraction(value: unknown): GenerationInteraction {
  const input = record(value);
  const id = text(input["id"], 100);
  if (!/^[a-zA-Z0-9-]+$/u.test(id)) throw new TypeError("Generation interaction id is invalid.");
  const expiresAt = input["expiresAt"] === undefined ? undefined : text(input["expiresAt"], 40);
  if (expiresAt !== undefined && !Number.isFinite(Date.parse(expiresAt))) throw new TypeError("Generation interaction expiry is invalid.");
  return { ...parseGenerationInteractionRequest(input), id, ...(expiresAt === undefined ? {} : { expiresAt }) };
}

export function parseGenerationInteractionResponse(value: unknown, request?: GenerationInteractionRequest): GenerationInteractionResponse {
  const input = record(value);
  if (input["kind"] === "cancel" && Object.keys(input).length === 1) return { kind: "cancel" };
  if (input["kind"] === "permission" && Object.keys(input).length === 2 && typeof input["approved"] === "boolean" && (request === undefined || request.kind === "permission")) return { kind: "permission", approved: input["approved"] };
  if (input["kind"] === "answer" && Object.keys(input).length === 3 && typeof input["wasFreeform"] === "boolean" && (request === undefined || request.kind === "question")) {
    const answer = text(input["answer"], 8_000);
    const wasFreeform = input["wasFreeform"];
    if (request?.kind === "question" && (wasFreeform ? request.allowFreeform === false : !request.choices?.includes(answer))) throw new TypeError("The answer does not match the requested input mode.");
    return { kind: "answer", answer, wasFreeform };
  }
  throw new TypeError("Generation interaction response is invalid.");
}

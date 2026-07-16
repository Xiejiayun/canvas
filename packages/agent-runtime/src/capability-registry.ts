import {
  reject,
  validateSelectionProjection,
} from "@societas/agent-contracts";
import type { BoardOperation } from "@societas/board-schema";

export type Mvp0OperationType = BoardOperation["type"];

export interface CapabilityDefinition {
  capability: string;
  contractVersion: string;
  allowedOperationTypes: readonly Mvp0OperationType[];
}

export interface CapabilityContract {
  contractVersion: string;
  allowedOperationTypes: readonly Mvp0OperationType[];
}

const DEFINITION_KEYS = [
  "capability",
  "contractVersion",
  "allowedOperationTypes",
] as const;

function validateDefinition(input: unknown): CapabilityDefinition {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    reject("invalid_contract_shape", "CapabilityDefinition must be an object");
  }
  const record = input as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!DEFINITION_KEYS.includes(key as (typeof DEFINITION_KEYS)[number])) {
      reject("forbidden_field", "CapabilityDefinition has key not in contract", {
        field: key,
      });
    }
  }
  if (typeof record["capability"] !== "string" || record["capability"] === "") {
    reject("missing_required_field", "CapabilityDefinition.capability is required");
  }
  if (
    typeof record["contractVersion"] !== "string" ||
    record["contractVersion"] === ""
  ) {
    reject(
      "missing_required_field",
      "CapabilityDefinition.contractVersion is required",
    );
  }
  validateSelectionProjection({
    selectedElementIds: [],
    pinnedContextRevisionId: "capability-registry-validation",
    allowedOperationTypes: record["allowedOperationTypes"],
  });
  return input as CapabilityDefinition;
}

function freezeDefinition(definition: CapabilityDefinition): CapabilityDefinition {
  return Object.freeze({
    capability: definition.capability,
    contractVersion: definition.contractVersion,
    allowedOperationTypes: Object.freeze([...definition.allowedOperationTypes]),
  });
}

export class CapabilityRegistry {
  readonly #contracts: ReadonlyMap<string, CapabilityContract>;

  constructor(definitions: readonly CapabilityDefinition[]) {
    if (!Array.isArray(definitions)) {
      reject("invalid_contract_shape", "CapabilityRegistry definitions must be an array");
    }
    const entries: Array<readonly [string, CapabilityContract]> = [];
    const seen = new Set<string>();
    for (const input of definitions) {
      const definition = freezeDefinition(validateDefinition(input));
      if (seen.has(definition.capability)) {
        reject("invalid_field_value", "CapabilityRegistry capability must be unique", {
          capability: definition.capability,
        });
      }
      seen.add(definition.capability);
      entries.push([
        definition.capability,
        Object.freeze({
          contractVersion: definition.contractVersion,
          allowedOperationTypes: definition.allowedOperationTypes,
        }),
      ]);
    }
    entries.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    this.#contracts = new Map(entries);
  }

  get(capability: string): CapabilityContract {
    const contract = this.#contracts.get(capability);
    if (contract === undefined) {
      reject("unsupported_enum_value", "CapabilityRegistry does not contain capability", {
        capability,
      });
    }
    return contract;
  }

  list(): readonly CapabilityDefinition[] {
    return Object.freeze(
      [...this.#contracts.entries()].map(([capability, contract]) =>
        Object.freeze({ capability, ...contract }),
      ),
    );
  }
}

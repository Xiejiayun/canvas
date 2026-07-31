export interface ResearchFolderSynthesisMemberAnalysis {
  ordinal: number;
  sourceId: string;
  sourceRevisionId: string;
  fileName: string;
  contentHash: string;
  inputCharacters: number;
  processedCharacters: number;
  truncated: boolean;
  summary: string;
}

export class ResearchFolderSynthesisContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResearchFolderSynthesisContractError";
  }
}

function boundedText(value: unknown, path: string, maximum: number): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maximum) {
    throw new ResearchFolderSynthesisContractError(`${path} is invalid`);
  }
  return value;
}

function nonNegativeInteger(value: unknown, path: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) {
    throw new ResearchFolderSynthesisContractError(`${path} is invalid`);
  }
  return Number(value);
}

export function validateResearchFolderSynthesisAnalyses(
  value: unknown,
): ResearchFolderSynthesisMemberAnalysis[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 10) {
    throw new ResearchFolderSynthesisContractError("analyses must contain 1 to 10 members");
  }
  const analyses = value.map((entry, index): ResearchFolderSynthesisMemberAnalysis => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new ResearchFolderSynthesisContractError(`analyses[${index}] is invalid`);
    }
    const input = entry as Record<string, unknown>;
    const allowed = [
      "ordinal",
      "sourceId",
      "sourceRevisionId",
      "fileName",
      "contentHash",
      "inputCharacters",
      "processedCharacters",
      "truncated",
      "summary",
    ];
    if (Object.keys(input).some((key) => !allowed.includes(key)) || input["ordinal"] !== index) {
      throw new ResearchFolderSynthesisContractError(`analyses[${index}] is not canonical`);
    }
    const contentHash = boundedText(input["contentHash"], `analyses[${index}].contentHash`, 71);
    if (!/^sha256:[a-f0-9]{64}$/u.test(contentHash)) {
      throw new ResearchFolderSynthesisContractError(`analyses[${index}].contentHash is invalid`);
    }
    const inputCharacters = nonNegativeInteger(input["inputCharacters"], `analyses[${index}].inputCharacters`);
    const processedCharacters = nonNegativeInteger(
      input["processedCharacters"],
      `analyses[${index}].processedCharacters`,
    );
    if (
      inputCharacters < 1
      || processedCharacters < 1
      || processedCharacters > inputCharacters
      || typeof input["truncated"] !== "boolean"
      || input["truncated"] !== (processedCharacters < inputCharacters)
    ) {
      throw new ResearchFolderSynthesisContractError(`analyses[${index}] processing bounds are inconsistent`);
    }
    return {
      ordinal: index,
      sourceId: boundedText(input["sourceId"], `analyses[${index}].sourceId`, 240),
      sourceRevisionId: boundedText(input["sourceRevisionId"], `analyses[${index}].sourceRevisionId`, 240),
      fileName: boundedText(input["fileName"], `analyses[${index}].fileName`, 120),
      contentHash,
      inputCharacters,
      processedCharacters,
      truncated: input["truncated"],
      summary: boundedText(input["summary"], `analyses[${index}].summary`, 4_000),
    };
  });
  if (new Set(analyses.map((analysis) => analysis.sourceRevisionId)).size !== analyses.length) {
    throw new ResearchFolderSynthesisContractError("analyses must reference unique source revisions");
  }
  return analyses;
}

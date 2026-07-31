export interface ResearchFolder {
  id: string;
  projectId: string;
  name: string;
  currentRevisionId: string;
  currentRevisionNumber: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ResearchFolderMember {
  ordinal: number;
  sourceId: string;
  sourceRevisionId: string;
  fileName: string;
  contentHash: string;
}

export interface ResearchFolderRevision {
  id: string;
  folderId: string;
  projectId: string;
  revisionNumber: number;
  members: ResearchFolderMember[];
  createdBy: string;
  createdAt: string;
}

export interface ResearchFolderRecord {
  folder: ResearchFolder;
  revision: ResearchFolderRevision;
}

export class ResearchFolderContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResearchFolderContractError";
  }
}

const text = (value: unknown, path: string, max = 240): string => {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > max) {
    throw new ResearchFolderContractError(`${path} is invalid`);
  }
  return value;
};

const timestamp = (value: unknown, path: string): string => {
  const result = text(value, path, 64);
  try {
    if (new Date(result).toISOString() !== result) {
      throw new ResearchFolderContractError(`${path} is not canonical`);
    }
  } catch {
    throw new ResearchFolderContractError(`${path} is not canonical`);
  }
  return result;
};

export function validateResearchFolderRecord(folderValue: unknown, revisionValue: unknown): ResearchFolderRecord {
  if (
    typeof folderValue !== "object" ||
    folderValue === null ||
    Array.isArray(folderValue) ||
    typeof revisionValue !== "object" ||
    revisionValue === null ||
    Array.isArray(revisionValue)
  ) {
    throw new ResearchFolderContractError("Folder record must contain objects");
  }
  const folder = folderValue as Record<string, unknown>;
  const revision = revisionValue as Record<string, unknown>;
  const folderAllowed = ["id", "projectId", "name", "currentRevisionId", "currentRevisionNumber", "createdBy", "createdAt", "updatedAt"];
  const revisionAllowed = ["id", "folderId", "projectId", "revisionNumber", "members", "createdBy", "createdAt"];
  if (
    Object.keys(folder).some((key) => !folderAllowed.includes(key)) ||
    Object.keys(revision).some((key) => !revisionAllowed.includes(key))
  ) {
    throw new ResearchFolderContractError("Folder record is not closed");
  }
  const membersValue = revision["members"];
  if (!Array.isArray(membersValue) || membersValue.length < 1 || membersValue.length > 10) {
    throw new ResearchFolderContractError("revision.members must contain 1 to 10 files");
  }
  const members = membersValue.map((value, index): ResearchFolderMember => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new ResearchFolderContractError(`revision.members[${index}] is invalid`);
    }
    const member = value as Record<string, unknown>;
    if (
      Object.keys(member).some((key) => !["ordinal", "sourceId", "sourceRevisionId", "fileName", "contentHash"].includes(key)) ||
      member["ordinal"] !== index
    ) {
      throw new ResearchFolderContractError(`revision.members[${index}] is not canonical`);
    }
    const contentHash = text(member["contentHash"], `revision.members[${index}].contentHash`, 71);
    if (!/^sha256:[a-f0-9]{64}$/u.test(contentHash)) {
      throw new ResearchFolderContractError(`revision.members[${index}].contentHash is invalid`);
    }
    return {
      ordinal: index,
      sourceId: text(member["sourceId"], "sourceId"),
      sourceRevisionId: text(member["sourceRevisionId"], "sourceRevisionId"),
      fileName: text(member["fileName"], "fileName", 120),
      contentHash,
    };
  });
  if (new Set(members.map((member) => member.sourceRevisionId)).size !== members.length) {
    throw new ResearchFolderContractError("Folder members must be unique");
  }
  const createdAt = timestamp(folder["createdAt"], "folder.createdAt");
  const updatedAt = timestamp(folder["updatedAt"], "folder.updatedAt");
  const result: ResearchFolderRecord = {
    folder: {
      id: text(folder["id"], "folder.id"),
      projectId: text(folder["projectId"], "folder.projectId"),
      name: text(folder["name"], "folder.name", 120),
      currentRevisionId: text(folder["currentRevisionId"], "folder.currentRevisionId"),
      currentRevisionNumber: Number(folder["currentRevisionNumber"]),
      createdBy: text(folder["createdBy"], "folder.createdBy"),
      createdAt,
      updatedAt,
    },
    revision: {
      id: text(revision["id"], "revision.id"),
      folderId: text(revision["folderId"], "revision.folderId"),
      projectId: text(revision["projectId"], "revision.projectId"),
      revisionNumber: Number(revision["revisionNumber"]),
      members,
      createdBy: text(revision["createdBy"], "revision.createdBy"),
      createdAt: timestamp(revision["createdAt"], "revision.createdAt"),
    },
  };
  if (
    result.folder.currentRevisionNumber !== 1 ||
    result.revision.revisionNumber !== 1 ||
    result.folder.id !== result.revision.folderId ||
    result.folder.projectId !== result.revision.projectId ||
    result.folder.currentRevisionId !== result.revision.id ||
    result.folder.createdBy !== result.revision.createdBy ||
    result.folder.createdAt !== result.folder.updatedAt ||
    result.folder.createdAt !== result.revision.createdAt
  ) {
    throw new ResearchFolderContractError("Folder head and revision are inconsistent");
  }
  return result;
}

export type ProjectApiTokenScope = "read" | "write";
export type ProjectApiTokenStatus = "active" | "expired" | "revoked";

export interface ProjectApiToken {
  projectId: string;
  tokenId: string;
  name: string;
  scope: ProjectApiTokenScope;
  status: ProjectApiTokenStatus;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt?: string;
  revokedBy?: string;
  revokedAt?: string;
}

export interface CreatedProjectApiToken {
  apiToken: ProjectApiToken;
  secret: string;
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${path} is invalid`);
  return value as Record<string, unknown>;
}

function closed(value: Record<string, unknown>, fields: readonly string[], path: string): void {
  if (Object.keys(value).some((field) => !fields.includes(field))) throw new Error(`${path} contains an unsupported field`);
}

function text(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${path} is invalid`);
  return value;
}

function timestamp(value: unknown, path: string): string {
  const result = text(value, path);
  if (Number.isNaN(Date.parse(result))) throw new Error(`${path} is invalid`);
  return result;
}

function apiToken(value: unknown, path: string): ProjectApiToken {
  const input = record(value, path);
  closed(input, ["projectId", "tokenId", "name", "scope", "status", "createdBy", "createdAt", "expiresAt", "lastUsedAt", "revokedBy", "revokedAt"], path);
  const scope = input["scope"];
  const status = input["status"];
  if (scope !== "read" && scope !== "write") throw new Error(`${path}.scope is invalid`);
  if (status !== "active" && status !== "expired" && status !== "revoked") throw new Error(`${path}.status is invalid`);
  const lastUsedAt = input["lastUsedAt"] === undefined ? undefined : timestamp(input["lastUsedAt"], `${path}.lastUsedAt`);
  const revokedBy = input["revokedBy"] === undefined ? undefined : text(input["revokedBy"], `${path}.revokedBy`);
  const revokedAt = input["revokedAt"] === undefined ? undefined : timestamp(input["revokedAt"], `${path}.revokedAt`);
  if ((revokedBy === undefined) !== (revokedAt === undefined) || (status === "revoked") !== (revokedAt !== undefined)) {
    throw new Error(`${path}.revocation is incoherent`);
  }
  return {
    projectId: text(input["projectId"], `${path}.projectId`),
    tokenId: text(input["tokenId"], `${path}.tokenId`),
    name: text(input["name"], `${path}.name`),
    scope,
    status,
    createdBy: text(input["createdBy"], `${path}.createdBy`),
    createdAt: timestamp(input["createdAt"], `${path}.createdAt`),
    expiresAt: timestamp(input["expiresAt"], `${path}.expiresAt`),
    ...(lastUsedAt === undefined ? {} : { lastUsedAt }),
    ...(revokedBy === undefined || revokedAt === undefined ? {} : { revokedBy, revokedAt }),
  };
}

async function request(path: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(path, {
    cache: "no-store",
    credentials: "same-origin",
    ...init,
    headers: init?.body === undefined ? init?.headers : { "content-type": "application/json", ...init.headers },
  });
  const body = await response.json() as unknown;
  if (!response.ok) {
    const rejection = typeof body === "object" && body !== null ? (body as { rejection?: { message?: unknown } }).rejection : undefined;
    throw new Error(typeof rejection?.message === "string" ? rejection.message : "Project API token request failed.");
  }
  return body;
}

export function parseProjectApiTokens(value: unknown): ProjectApiToken[] {
  const input = record(value, "API token response");
  closed(input, ["apiTokens"], "API token response");
  if (!Array.isArray(input["apiTokens"]) || input["apiTokens"].length > 100) throw new Error("API token response.apiTokens is invalid");
  const tokens = input["apiTokens"].map((item, index) => apiToken(item, `API token response.apiTokens[${index}]`));
  if (new Set(tokens.map((token) => token.tokenId)).size !== tokens.length) throw new Error("API token response contains duplicate ids");
  return tokens;
}

export function parseCreatedProjectApiToken(value: unknown): CreatedProjectApiToken {
  const input = record(value, "created API token response");
  closed(input, ["apiToken", "secret"], "created API token response");
  const secret = text(input["secret"], "created API token response.secret");
  if (!/^canvas_pat_[A-Za-z0-9_-]{43}$/u.test(secret)) throw new Error("created API token response.secret is invalid");
  return { apiToken: apiToken(input["apiToken"], "created API token response.apiToken"), secret };
}

export async function loadProjectApiTokens(projectId: string): Promise<ProjectApiToken[]> {
  return parseProjectApiTokens(await request(`/api/projects/${encodeURIComponent(projectId)}/api-tokens`));
}

export async function createProjectApiToken(
  projectId: string,
  input: { name: string; scope: ProjectApiTokenScope; expiresAt: string },
): Promise<CreatedProjectApiToken> {
  return parseCreatedProjectApiToken(await request(`/api/projects/${encodeURIComponent(projectId)}/api-tokens`, {
    method: "POST",
    body: JSON.stringify(input),
  }));
}

export async function revokeProjectApiToken(projectId: string, tokenId: string): Promise<ProjectApiToken> {
  const input = record(await request(`/api/projects/${encodeURIComponent(projectId)}/api-tokens/${encodeURIComponent(tokenId)}/revoke`, {
    method: "POST",
    body: JSON.stringify({ expectedStatus: "active" }),
  }), "revoked API token response");
  closed(input, ["apiToken"], "revoked API token response");
  return apiToken(input["apiToken"], "revoked API token response.apiToken");
}

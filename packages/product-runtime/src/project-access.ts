import type {
  BootstrapProjectOwnerInput,
  ProjectMembership,
  ProjectMembershipRole,
} from "@societas/persistence-postgres";

import type { ProductRuntimeConfig } from "./config.js";
import type { ProductRequestIdentity } from "./google-auth-store.js";

export interface ProjectAccessCapabilities {
  read: true;
  edit: boolean;
  comment: boolean;
  manageMembers: boolean;
}

export interface ProjectAccess {
  projectId: string;
  actor: Pick<ProductRequestIdentity, "actorId" | "email" | "displayName">;
  role: ProjectMembershipRole;
  capabilities: ProjectAccessCapabilities;
}

export interface ProjectMembershipPort {
  getMembership(tenantId: string, projectId: string, actorId: string): Promise<ProjectMembership | undefined>;
  bootstrapOwner(input: BootstrapProjectOwnerInput): Promise<ProjectMembership | undefined>;
}

export type ProjectAccessResolution =
  | { status: "allowed"; access: ProjectAccess }
  | { status: "not_found" }
  | { status: "forbidden"; access: ProjectAccess; reason: "project_role" | "api_token_scope" };

function capabilities(role: ProjectMembershipRole): ProjectAccessCapabilities {
  const edit = role === "owner" || role === "editor";
  return {
    read: true,
    edit,
    comment: edit || role === "commenter",
    manageMembers: role === "owner",
  };
}

function access(identity: ProductRequestIdentity, projectId: string, role: ProjectMembershipRole): ProjectAccess {
  return {
    projectId,
    actor: {
      actorId: identity.actorId,
      email: identity.email,
      displayName: identity.displayName,
    },
    role,
    capabilities: capabilities(role),
  };
}

function methodOf(raw: unknown): string | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const method = (raw as Record<string, unknown>)["method"];
  return typeof method === "string" ? method.toUpperCase() : undefined;
}

export class ProjectAccessAuthorizer {
  constructor(
    private readonly memberships: ProjectMembershipPort,
    private readonly config: Pick<
      ProductRuntimeConfig,
      "tenantId" | "projectId" | "agentActorId" | "nodeEnv" | "devAuthEnabled" | "workspaceOwnerEmails"
    >,
    private readonly now: () => string,
    private readonly bootstrapGoogleOwners = true,
  ) {}

  async resolve(identity: ProductRequestIdentity): Promise<ProjectAccess | undefined> {
    if (identity.authMethod === "service") {
      return identity.actorId === this.config.agentActorId
        ? access(identity, this.config.projectId, "editor")
        : undefined;
    }
    if (
      identity.authMethod === "api_token"
      && (identity.apiTokenProjectId !== this.config.projectId
        || identity.apiTokenId === undefined
        || identity.apiTokenScope === undefined)
    ) return undefined;
    let membership = await this.memberships.getMembership(
      this.config.tenantId,
      this.config.projectId,
      identity.actorId,
    );
    if (membership === undefined) {
      const normalizedEmail = identity.email.trim().toLowerCase();
      const configuredOwner = this.bootstrapGoogleOwners && this.config.workspaceOwnerEmails.includes(normalizedEmail);
      const developmentOwner = identity.authMethod === "development"
        && this.config.devAuthEnabled
        && this.config.nodeEnv !== "production";
      const firstLocalMember = this.bootstrapGoogleOwners && this.config.nodeEnv !== "production"
        && this.config.workspaceOwnerEmails.length === 0
        && (identity.authMethod === "google" || developmentOwner);
      if (configuredOwner || developmentOwner || firstLocalMember) {
        membership = await this.memberships.bootstrapOwner({
          tenantId: this.config.tenantId,
          projectId: this.config.projectId,
          actorId: identity.actorId,
          email: normalizedEmail,
          displayName: identity.displayName,
          createdAt: this.now(),
          mode: configuredOwner || developmentOwner ? "configured-owner" : "first-member",
        });
      }
    }
    return membership === undefined ? undefined : access(identity, this.config.projectId, membership.role);
  }

  async authorize(raw: unknown, identity: ProductRequestIdentity): Promise<ProjectAccessResolution> {
    const resolved = await this.resolve(identity);
    if (resolved === undefined) return { status: "not_found" };
    const method = methodOf(raw);
    if (
      identity.authMethod === "api_token"
      && identity.apiTokenScope === "read"
      && method !== undefined
      && method !== "GET"
      && method !== "HEAD"
    ) return { status: "forbidden", access: resolved, reason: "api_token_scope" };
    return method !== undefined && method !== "GET" && method !== "HEAD" && !resolved.capabilities.edit
      ? { status: "forbidden", access: resolved, reason: "project_role" }
      : { status: "allowed", access: resolved };
  }
}

export function projectAccessResponse(access: ProjectAccess) {
  return {
    statusCode: 200,
    body: { membership: access },
    headers: { "cache-control": "no-store" },
  };
}

export function projectAccessDeniedResponse(result: Exclude<ProjectAccessResolution, { status: "allowed" }>) {
  if (result.status === "not_found") {
    return {
      statusCode: 404,
      body: { rejection: { code: "resource_not_found", message: "Resource not found." } },
    };
  }
  if (result.reason === "api_token_scope") {
    return {
      statusCode: 403,
      body: {
        rejection: {
          code: "insufficient_api_token_scope",
          message: "This API token is read-only for the requested operation.",
          detail: { actualScope: "read", requiredScopes: ["write"] },
        },
      },
    };
  }
  return {
    statusCode: 403,
    body: {
      rejection: {
        code: "insufficient_project_role",
        message: "This workspace role is read-only for the requested operation.",
        detail: {
          actualRole: result.access.role,
          requiredRoles: ["owner", "editor"],
        },
      },
    },
  };
}

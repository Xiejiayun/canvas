import { createHash, randomBytes } from "node:crypto";
import type { ProjectApiTokenPrincipal } from "@societas/persistence-postgres";

const TOKEN_PREFIX = "canvas_pat_";
const TOKEN_PATTERN = /^canvas_pat_[A-Za-z0-9_-]{43}$/u;

export interface ProjectApiTokenAuthenticationPort {
  authenticateToken(tokenHash: string, now: string): Promise<ProjectApiTokenPrincipal | undefined>;
}

export function mintProjectApiTokenSecret(bytes: (size: number) => Buffer = randomBytes): string {
  const secret = `${TOKEN_PREFIX}${bytes(32).toString("base64url")}`;
  if (!TOKEN_PATTERN.test(secret)) throw new Error("Project API token generator returned an invalid secret");
  return secret;
}

export function hashProjectApiTokenSecret(value: string): string {
  if (!TOKEN_PATTERN.test(value)) throw new TypeError("Project API token secret is malformed");
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

export function isProjectApiTokenSecret(value: string): boolean {
  return TOKEN_PATTERN.test(value);
}

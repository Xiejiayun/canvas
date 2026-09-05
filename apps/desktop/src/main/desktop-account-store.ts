import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { CredentialCipher } from "./model-settings.js";

export interface DesktopGoogleAccount {
  actorId: string;
  subject: string;
  email: string;
  displayName: string;
  pictureUrl?: string;
  authMethod: "google";
}

export interface DesktopAccountState {
  account?: DesktopGoogleAccount;
  googleClientId: string;
}

export interface AuthenticatedGoogleAccount {
  account: DesktopGoogleAccount;
  accessToken?: string;
  accessTokenExpiresAt?: string;
  refreshToken?: string;
}

export interface DesktopGoogleCredentials extends AuthenticatedGoogleAccount {
  accessToken: string;
  accessTokenExpiresAt: string;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

export function validateGoogleClientId(value: unknown): string {
  if (typeof value !== "string") throw new Error("Google OAuth client ID must be a string.");
  const clientId = value.trim();
  if (clientId.length > 320 || !/^[a-zA-Z0-9._-]+\.apps\.googleusercontent\.com$/u.test(clientId)) {
    throw new Error("Enter a valid Google OAuth Desktop client ID.");
  }
  return clientId;
}

function account(value: unknown): DesktopGoogleAccount {
  const item = record(value);
  if (
    item === undefined
    || typeof item["subject"] !== "string"
    || typeof item["email"] !== "string"
    || typeof item["displayName"] !== "string"
    || item["actorId"] !== `google:${item["subject"]}`
    || item["authMethod"] !== "google"
    || (item["pictureUrl"] !== undefined && typeof item["pictureUrl"] !== "string")
  ) throw new Error("Saved Google account is invalid.");
  return structuredClone(item) as unknown as DesktopGoogleAccount;
}

export class DesktopAccountStore {
  readonly #settingsPath: string;
  readonly #sessionPath: string;
  readonly #defaultClientId: string;
  readonly #cipher: CredentialCipher;

  constructor(directory: string, cipher: CredentialCipher, defaultClientId = "") {
    mkdirSync(directory, { recursive: true });
    this.#settingsPath = join(directory, "account-settings.json");
    this.#sessionPath = join(directory, "google-session.bin");
    this.#defaultClientId = defaultClientId.trim() === "" ? "" : validateGoogleClientId(defaultClientId);
    this.#cipher = cipher;
  }

  #writeAtomic(path: string, value: string | Buffer): void {
    const temporary = `${path}.tmp`;
    writeFileSync(temporary, value, { mode: 0o600 });
    renameSync(temporary, path);
  }

  clientId(): string {
    if (!existsSync(this.#settingsPath)) return this.#defaultClientId;
    const settings = record(JSON.parse(readFileSync(this.#settingsPath, "utf8")) as unknown);
    return settings?.["googleClientId"] === "" ? "" : validateGoogleClientId(settings?.["googleClientId"]);
  }

  state(): DesktopAccountState {
    const clientId = this.clientId();
    if (!existsSync(this.#sessionPath)) return { googleClientId: clientId };
    try {
      if (!this.#cipher.isAvailable()) return { googleClientId: clientId };
      const session = record(JSON.parse(this.#cipher.decrypt(readFileSync(this.#sessionPath))) as unknown);
      const savedAccount = session?.["account"];
      return {
        googleClientId: clientId,
        ...(session?.["clientId"] === clientId && savedAccount !== undefined ? { account: account(savedAccount) } : {}),
      };
    } catch {
      return { googleClientId: clientId };
    }
  }

  credentials(): DesktopGoogleCredentials | undefined {
    if (!existsSync(this.#sessionPath) || !this.#cipher.isAvailable()) return undefined;
    try {
      const session = record(JSON.parse(this.#cipher.decrypt(readFileSync(this.#sessionPath))) as unknown);
      const accessToken = session?.["accessToken"];
      const accessTokenExpiresAt = session?.["accessTokenExpiresAt"];
      if (
        session?.["clientId"] !== this.clientId()
        || typeof accessToken !== "string"
        || accessToken === ""
        || typeof accessTokenExpiresAt !== "string"
        || !Number.isFinite(Date.parse(accessTokenExpiresAt))
        || session["account"] === undefined
      ) return undefined;
      return {
        account: account(session["account"]),
        accessToken,
        accessTokenExpiresAt: new Date(accessTokenExpiresAt).toISOString(),
        ...(typeof session["refreshToken"] === "string" && session["refreshToken"] !== "" ? { refreshToken: session["refreshToken"] } : {}),
      };
    } catch {
      return undefined;
    }
  }

  saveClientId(value: unknown): DesktopAccountState {
    const clientId = validateGoogleClientId(value);
    if (clientId !== this.clientId()) this.disconnect();
    this.#writeAtomic(this.#settingsPath, `${JSON.stringify({ googleClientId: clientId }, null, 2)}\n`);
    return this.state();
  }

  saveAuthenticated(clientId: string, value: AuthenticatedGoogleAccount): DesktopAccountState {
    const configuredClientId = this.clientId();
    if (clientId === "") throw new Error("Google OAuth client ID is not configured.");
    if (configuredClientId !== clientId) throw new Error("Google OAuth client changed while sign-in was in progress.");
    const validated = account(value.account);
    if (!this.#cipher.isAvailable()) {
      throw new Error("Operating-system credential encryption is unavailable.");
    }
    this.#writeAtomic(this.#sessionPath, this.#cipher.encrypt(JSON.stringify({
      clientId,
      account: validated,
      ...(value.accessToken === undefined ? {} : { accessToken: value.accessToken }),
      ...(value.accessTokenExpiresAt === undefined ? {} : { accessTokenExpiresAt: value.accessTokenExpiresAt }),
      ...(value.refreshToken === undefined ? {} : { refreshToken: value.refreshToken }),
    })));
    return this.state();
  }

  updateAccessToken(accessToken: string, accessTokenExpiresAt: string): void {
    const current = this.credentials();
    if (current === undefined) throw new Error("Google account credentials are unavailable. Sign in again.");
    if (accessToken.trim() === "" || !Number.isFinite(Date.parse(accessTokenExpiresAt))) {
      throw new Error("Refreshed Google access token is invalid.");
    }
    this.saveAuthenticated(this.clientId(), {
      account: current.account,
      accessToken: accessToken.trim(),
      accessTokenExpiresAt: new Date(accessTokenExpiresAt).toISOString(),
      ...(current.refreshToken === undefined ? {} : { refreshToken: current.refreshToken }),
    });
  }

  disconnect(): DesktopAccountState {
    rmSync(this.#sessionPath, { force: true });
    return { googleClientId: this.clientId() };
  }
}

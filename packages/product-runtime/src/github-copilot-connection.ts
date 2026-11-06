import {
  UserModelConnectionStoreError,
  type ConnectGitHubCopilotInput,
  type SaveGitHubCopilotSettingsInput,
  type StoredGitHubCopilotConnection,
} from "@societas/persistence-postgres";

import {
  CopilotPrototypeGenerationProvider,
  createCopilotWorkflowModel,
  listCopilotModels,
  testCopilotConnection,
  type CopilotConnectionOptions,
  type CopilotPrototypeGenerationProviderOptions,
} from "./copilot-prototype-generation-provider.js";
import { ModelCredentialCipher } from "./model-connection.js";
import type { PrototypeGenerationProvider } from "./prototype-generation-provider.js";
import type { HtmlAppInspector } from "./html-app-inspector.js";
import { inspectedHtmlGenerationProvider } from "./html-generation-boundary.js";
import type { StructuredWorkflowModel } from "./workflow-structured-provider.js";

export interface GitHubCopilotCredential {
  accessToken: string;
  expiresAt?: string;
  refreshToken?: string;
  refreshTokenExpiresAt?: string;
}

export interface GitHubCopilotSettingsDraft {
  model: string;
  timeoutMs: number;
}

export interface PublicGitHubCopilotConnection {
  version: number;
  authorized: boolean;
  selected: boolean;
  model: string;
  timeoutMs: number;
  githubUser?: { id: string; login: string };
  verifiedAt?: string;
  updatedAt?: string;
}

export interface GitHubCopilotConnectionStorePort {
  get(tenantId: string, actorId: string): Promise<StoredGitHubCopilotConnection | undefined>;
  connect(input: ConnectGitHubCopilotInput): Promise<StoredGitHubCopilotConnection>;
  saveSettings(input: SaveGitHubCopilotSettingsInput): Promise<StoredGitHubCopilotConnection>;
  replaceCredential(tenantId: string, actorId: string, expectedCredentialVersion: string, credentialEnvelope: Record<string, unknown>): Promise<boolean>;
  disconnect(tenantId: string, actorId: string, expectedVersion: number): Promise<void>;
  deactivate(tenantId: string, actorId: string): Promise<void>;
}

export interface GitHubCopilotSdkPort {
  listModels(options: CopilotConnectionOptions): Promise<Array<{ id: string; name: string }>>;
  testConnection(options: CopilotPrototypeGenerationProviderOptions): Promise<void>;
  createProvider(options: CopilotPrototypeGenerationProviderOptions): PrototypeGenerationProvider;
  createWorkflowModel?(options: CopilotPrototypeGenerationProviderOptions): StructuredWorkflowModel;
}

export interface GitHubCopilotConnectionServiceOptions {
  htmlAppInspector?: HtmlAppInspector;
  tenantId: string;
  cipher?: ModelCredentialCipher;
  now?: () => string;
  refreshCredential?: (credential: GitHubCopilotCredential) => Promise<GitHubCopilotCredential>;
  sdk?: GitHubCopilotSdkPort;
}

const DEFAULT_STATUS: PublicGitHubCopilotConnection = {
  version: 0, authorized: false, selected: false, model: "", timeoutMs: 180_000,
};

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError("GitHub Copilot settings must be an object.");
  return value as Record<string, unknown>;
}

function settingsDraft(raw: unknown, requireModel: boolean): GitHubCopilotSettingsDraft {
  const value = record(raw);
  if (Reflect.ownKeys(value).some((key) => key !== "model" && key !== "timeoutMs")) throw new TypeError("GitHub Copilot settings contain an unsupported field.");
  const model = value["model"];
  const timeoutMs = value["timeoutMs"];
  if (typeof model !== "string" || model.length > 160 || (requireModel && model.trim() === "")) throw new TypeError("Choose a GitHub Copilot model.");
  if (!Number.isSafeInteger(timeoutMs) || (timeoutMs as number) < 5_000 || (timeoutMs as number) > 300_000) {
    throw new TypeError("GitHub Copilot timeout must be from 5 to 300 seconds.");
  }
  return { model: model.trim(), timeoutMs: timeoutMs as number };
}

function credentialValue(raw: unknown): GitHubCopilotCredential {
  const value = record(raw);
  if (Object.keys(value).some((key) => !["accessToken", "expiresAt", "refreshToken", "refreshTokenExpiresAt"].includes(key))) {
    throw new Error("GitHub Copilot authorization is invalid. Connect GitHub again.");
  }
  const accessToken = value["accessToken"];
  const refreshToken = value["refreshToken"];
  if (typeof accessToken !== "string" || accessToken.trim() === "" || accessToken.length > 16_384
    || (refreshToken !== undefined && (typeof refreshToken !== "string" || refreshToken.trim() === "" || refreshToken.length > 16_384))) {
    throw new Error("GitHub Copilot authorization is invalid. Connect GitHub again.");
  }
  const expiresAt = value["expiresAt"];
  const refreshTokenExpiresAt = value["refreshTokenExpiresAt"];
  for (const expiry of [expiresAt, refreshTokenExpiresAt]) {
    if (expiry !== undefined && (typeof expiry !== "string" || !Number.isFinite(Date.parse(expiry)))) {
      throw new Error("GitHub Copilot authorization is invalid. Connect GitHub again.");
    }
  }
  return {
    accessToken,
    ...(typeof expiresAt === "string" ? { expiresAt } : {}),
    ...(typeof refreshToken === "string" ? { refreshToken } : {}),
    ...(typeof refreshTokenExpiresAt === "string" ? { refreshTokenExpiresAt } : {}),
  };
}

export function githubCopilotCredentialAad(tenantId: string, actorId: string): Buffer {
  return Buffer.from(JSON.stringify(["github-copilot", tenantId, actorId]), "utf8");
}

export class GitHubCopilotConnectionService {
  readonly #store: GitHubCopilotConnectionStorePort;
  readonly #tenantId: string;
  readonly #cipher: ModelCredentialCipher | undefined;
  readonly #now: () => string;
  readonly #refreshCredential: GitHubCopilotConnectionServiceOptions["refreshCredential"];
  readonly #sdk: GitHubCopilotSdkPort;
  readonly #htmlAppInspector: HtmlAppInspector | undefined;
  readonly #refreshing = new Map<string, Promise<string>>();

  constructor(store: GitHubCopilotConnectionStorePort, options: GitHubCopilotConnectionServiceOptions) {
    this.#store = store;
    this.#tenantId = options.tenantId;
    this.#cipher = options.cipher;
    this.#now = options.now ?? (() => new Date().toISOString());
    this.#refreshCredential = options.refreshCredential;
    this.#htmlAppInspector = options.htmlAppInspector;
    this.#sdk = options.sdk ?? {
      listModels: listCopilotModels,
      testConnection: testCopilotConnection,
      createProvider: (input) => new CopilotPrototypeGenerationProvider(input),
      createWorkflowModel: createCopilotWorkflowModel,
    };
  }

  #encrypt(actorId: string, credential: GitHubCopilotCredential): Record<string, unknown> {
    if (this.#cipher === undefined) throw new Error("Account model credential encryption is unavailable.");
    return this.#cipher.encrypt(JSON.stringify(credentialValue(credential)), githubCopilotCredentialAad(this.#tenantId, actorId));
  }

  #decrypt(connection: StoredGitHubCopilotConnection): GitHubCopilotCredential {
    if (this.#cipher === undefined) throw new Error("Account model credential encryption is unavailable.");
    try {
      return credentialValue(JSON.parse(this.#cipher.decrypt(connection.credentialEnvelope, githubCopilotCredentialAad(this.#tenantId, connection.actorId))) as unknown);
    } catch {
      throw new Error("GitHub Copilot authorization could not be read. Connect GitHub again.");
    }
  }

  #refreshAvailable(credential: GitHubCopilotCredential, now: number): boolean {
    return credential.refreshToken !== undefined && this.#refreshCredential !== undefined
      && (credential.refreshTokenExpiresAt === undefined || Date.parse(credential.refreshTokenExpiresAt) > now);
  }

  #public(connection: StoredGitHubCopilotConnection): PublicGitHubCopilotConnection {
    const credential = this.#decrypt(connection);
    const now = Date.parse(this.#now());
    return {
      version: connection.version,
      authorized: credential.expiresAt === undefined || Date.parse(credential.expiresAt) > now || this.#refreshAvailable(credential, now),
      selected: connection.selected,
      model: connection.model,
      timeoutMs: connection.timeoutMs,
      githubUser: structuredClone(connection.githubUser),
      ...(connection.verifiedAt === undefined ? {} : { verifiedAt: connection.verifiedAt }),
      updatedAt: connection.updatedAt,
    };
  }

  async status(actorId: string): Promise<PublicGitHubCopilotConnection> {
    const connection = await this.#store.get(this.#tenantId, actorId);
    return connection === undefined ? { ...DEFAULT_STATUS } : this.#public(connection);
  }

  async connect(actorId: string, input: { githubUser: { id: string; login: string }; credential: GitHubCopilotCredential }, expectedVersion: number, expectedAuthorizationId?: string | null): Promise<PublicGitHubCopilotConnection> {
    const saved = await this.#store.connect({
      tenantId: this.#tenantId, actorId, expectedVersion, githubUser: input.githubUser,
      ...(expectedAuthorizationId === undefined ? {} : { expectedAuthorizationId }),
      credentialEnvelope: this.#encrypt(actorId, input.credential), now: this.#now(),
    });
    return this.#public(saved);
  }

  async #token(actorId: string): Promise<string> {
    const current = await this.#store.get(this.#tenantId, actorId);
    if (current === undefined) throw new Error("Connect GitHub before using Copilot.");
    const credential = this.#decrypt(current);
    const now = Date.parse(this.#now());
    if (credential.expiresAt === undefined || Date.parse(credential.expiresAt) > now + 60_000) return credential.accessToken;
    if (!this.#refreshAvailable(credential, now)) {
      if (Date.parse(credential.expiresAt) > now) return credential.accessToken;
      throw new Error("GitHub Copilot authorization expired. Connect GitHub again.");
    }
    const existing = this.#refreshing.get(actorId);
    if (existing !== undefined) return existing;
    const pending = this.#refresh(actorId, current, credential);
    this.#refreshing.set(actorId, pending);
    try { return await pending; } finally {
      if (this.#refreshing.get(actorId) === pending) this.#refreshing.delete(actorId);
    }
  }

  async #refresh(actorId: string, current: StoredGitHubCopilotConnection, credential: GitHubCopilotCredential): Promise<string> {
    try {
      const refreshed = credentialValue(await this.#refreshCredential!(credential));
      if (refreshed.expiresAt !== undefined && Date.parse(refreshed.expiresAt) <= Date.parse(this.#now())) {
        throw new Error("Refreshed authorization already expired.");
      }
      const replaced = await this.#store.replaceCredential(this.#tenantId, actorId, current.credentialVersion, this.#encrypt(actorId, refreshed));
      if (replaced) return refreshed.accessToken;
    } catch {
      const latest = await this.#store.get(this.#tenantId, actorId);
      if (latest === undefined || latest.credentialVersion === current.credentialVersion) {
        throw new Error("GitHub Copilot authorization could not be refreshed. Connect GitHub again.");
      }
    }
    const latest = await this.#store.get(this.#tenantId, actorId);
    if (latest === undefined) throw new Error("GitHub Copilot was disconnected.");
    const winner = this.#decrypt(latest);
    if (winner.expiresAt !== undefined && Date.parse(winner.expiresAt) <= Date.parse(this.#now())) {
      throw new Error("GitHub Copilot authorization expired. Connect GitHub again.");
    }
    return winner.accessToken;
  }

  async listModels(actorId: string): Promise<Array<{ id: string; name: string }>> {
    try {
      return await this.#sdk.listModels({ tokenProvider: () => this.#token(actorId), timeoutMs: 30_000 });
    } catch {
      throw new Error("Unable to list GitHub Copilot models. Check your GitHub authorization and Copilot access.");
    }
  }

  async test(actorId: string, raw: unknown): Promise<{ ok: true; models: string[]; model: string; message: string }> {
    const draft = settingsDraft(raw, false);
    const models = await this.listModels(actorId);
    const model = draft.model || models[0]?.id;
    if (model === undefined || !models.some((item) => item.id === model)) throw new TypeError("Choose a model available to your GitHub Copilot account.");
    try {
      await this.#sdk.testConnection({ tokenProvider: () => this.#token(actorId), model, timeoutMs: Math.min(draft.timeoutMs, 30_000) });
    } catch {
      throw new Error("GitHub Copilot generation test failed. Check your GitHub authorization and Copilot access.");
    }
    return { ok: true, models: models.map((item) => item.id), model, message: `Connected. Verified GitHub Copilot generation with ${model}.` };
  }

  async save(actorId: string, expectedVersion: number, raw: unknown): Promise<PublicGitHubCopilotConnection> {
    const draft = settingsDraft(raw, true);
    const current = await this.#store.get(this.#tenantId, actorId);
    if (current === undefined) throw new Error("Connect GitHub before selecting a Copilot model.");
    if (current.version !== expectedVersion) throw new UserModelConnectionStoreError("conflicting_record", "GitHub Copilot connection changed");
    const verified = await this.test(actorId, draft);
    const saved = await this.#store.saveSettings({
      tenantId: this.#tenantId, actorId, expectedVersion, model: verified.model,
      expectedAuthorizationId: current.authorizationId,
      timeoutMs: draft.timeoutMs, verifiedAt: this.#now(),
    });
    return this.#public(saved);
  }

  async disconnect(actorId: string, expectedVersion: number): Promise<void> {
    await this.#store.disconnect(this.#tenantId, actorId, expectedVersion);
  }

  async deactivate(actorId: string): Promise<void> {
    await this.#store.deactivate(this.#tenantId, actorId);
  }

  async resolveWorkflowModel(actorId: string): Promise<StructuredWorkflowModel | undefined> {
    const current = await this.#store.get(this.#tenantId, actorId);
    if (current?.selected !== true) return undefined;
    if (!this.#sdk.createWorkflowModel) throw new Error("The selected Copilot integration cannot execute structured workflows.");
    const assertCurrent = async () => {
      const latest = await this.#store.get(this.#tenantId, actorId);
      if (latest?.selected !== true || latest.authorizationId !== current.authorizationId || latest.version !== current.version) throw new Error("GitHub Copilot connection changed. Retry the workflow with the selected model.");
    };
    const model = this.#sdk.createWorkflowModel({
      model: current.model, timeoutMs: current.timeoutMs,
      tokenProvider: async () => { const token = await this.#token(actorId); await assertCurrent(); return token; },
    });
    return { id: model.id, async generate(input) {
      input.signal.throwIfAborted(); await assertCurrent();
      const result = await model.generate(input);
      await assertCurrent(); input.signal.throwIfAborted();
      return result;
    } };
  }

  async resolveProvider(actorId: string, expected?: { version: number; model: string; timeoutMs: number; updatedAt: string }): Promise<PrototypeGenerationProvider | undefined> {
    const current = await this.#store.get(this.#tenantId, actorId);
    if (current?.selected !== true) return undefined;
    if (expected !== undefined && (current.version !== expected.version || current.model !== expected.model || current.timeoutMs !== expected.timeoutMs || current.updatedAt !== expected.updatedAt)) throw new Error("The original GitHub Copilot model connection changed.");
    return inspectedHtmlGenerationProvider(this.#sdk.createProvider({
      ...(this.#htmlAppInspector === undefined ? {} : { htmlAppInspector: this.#htmlAppInspector }),
      tokenProvider: async () => {
        const token = await this.#token(actorId);
        const latest = await this.#store.get(this.#tenantId, actorId);
        if (latest?.selected !== true || latest.authorizationId !== current.authorizationId || latest.version !== current.version) {
          throw new Error("GitHub Copilot connection changed. Retry generation with the selected model.");
        }
        return token;
      },
      model: current.model,
      timeoutMs: current.timeoutMs,
    }), this.#htmlAppInspector);
  }
}

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export type ModelProtocol = "openai-chat-completions" | "openai-responses";

export interface PublicModelSettings {
  protocol: ModelProtocol;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  hasApiKey: boolean;
}

export interface ModelSettingsDraft {
  protocol: ModelProtocol;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  apiKey?: string;
  clearApiKey?: boolean;
}

export interface ResolvedModelSettings extends Omit<PublicModelSettings, "hasApiKey"> {
  apiKey?: string;
}

export interface CredentialCipher {
  isAvailable(): boolean;
  encrypt(value: string): Buffer;
  decrypt(value: Buffer): string;
}

const DEFAULT_SETTINGS: Omit<PublicModelSettings, "hasApiKey"> = {
  protocol: "openai-responses",
  baseUrl: "",
  model: "",
  timeoutMs: 180_000,
};

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function normalizedBaseUrl(value: unknown): string {
  if (typeof value !== "string" || value.length > 2_048) throw new Error("Model Base URL is invalid.");
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new Error("Model Base URL must be an absolute URL."); }
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
    || url.username !== ""
    || url.password !== ""
    || url.search !== ""
    || url.hash !== ""
  ) throw new Error("Model Base URL must use HTTPS or loopback HTTP without credentials, query, or fragment.");
  return url.toString().replace(/\/$/u, "");
}

export function normalizeModelSettings(value: unknown, requireModel = true): Omit<PublicModelSettings, "hasApiKey"> {
  const input = record(value);
  if (input === undefined) throw new Error("Model settings must be an object.");
  const protocol = input["protocol"];
  if (protocol !== "openai-chat-completions" && protocol !== "openai-responses") {
    throw new Error("Model protocol is unsupported.");
  }
  const modelValue = input["model"];
  if (typeof modelValue !== "string" || modelValue.length > 160 || (requireModel && modelValue.trim() === "")) {
    throw new Error(requireModel ? "Model ID is required." : "Model ID must be at most 160 characters.");
  }
  const timeoutMs = input["timeoutMs"];
  if (!Number.isSafeInteger(timeoutMs) || (timeoutMs as number) < 5_000 || (timeoutMs as number) > 300_000) {
    throw new Error("Model timeout must be from 5 to 300 seconds.");
  }
  return {
    protocol,
    baseUrl: normalizedBaseUrl(input["baseUrl"]),
    model: modelValue.trim(),
    timeoutMs: timeoutMs as number,
  };
}

export class ModelSettingsStore {
  readonly #settingsPath: string;
  readonly #credentialPath: string;
  readonly #accountSourcePath: string;
  readonly #generationRevisionPath: string;
  readonly #cipher: CredentialCipher;

  constructor(directory: string, cipher: CredentialCipher) {
    mkdirSync(directory, { recursive: true });
    this.#settingsPath = join(directory, "model-settings.json");
    this.#credentialPath = join(directory, "model-credential.bin");
    this.#accountSourcePath = join(directory, "model-account-source");
    this.#generationRevisionPath = join(directory, "model-generation-revision");
    this.#cipher = cipher;
  }

  #writeAtomic(path: string, value: string | Buffer): void {
    const temporary = `${path}.tmp`;
    writeFileSync(temporary, value, { mode: 0o600 });
    renameSync(temporary, path);
  }

  /** Opaque non-secret revision; a credential replacement also invalidates it. */
  generationRevision(): string {
    if (!existsSync(this.#generationRevisionPath)) {
      try { writeFileSync(this.#generationRevisionPath, `${randomUUID()}\n`, { mode: 0o600, flag: "wx" }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    }
    const revision = readFileSync(this.#generationRevisionPath, "utf8").trim();
    if (!/^[a-f0-9-]{36}$/u.test(revision)) throw new Error("The saved model connection revision is damaged.");
    return revision;
  }

  #invalidateGeneration(): void {
    // Invalidate before either file changes: interruption between credential and
    // settings writes must not let a retained request use replacement credentials.
    this.#writeAtomic(this.#generationRevisionPath, `${randomUUID()}\n`);
  }

  #credentialFor(baseUrl: string): string | undefined {
    if (!existsSync(this.#credentialPath)) return undefined;
    if (!this.#cipher.isAvailable()) throw new Error("The saved model API key is unavailable. Unlock the operating-system credential store or remove the key in Model Settings.");
    let payload: Record<string, unknown> | undefined;
    try {
      payload = record(JSON.parse(this.#cipher.decrypt(readFileSync(this.#credentialPath))) as unknown);
    } catch {
      throw new Error("The saved model API key could not be decrypted. Unlock the operating-system credential store or remove the key in Model Settings.");
    }
    if (payload === undefined || payload["baseUrl"] !== baseUrl || typeof payload["apiKey"] !== "string") return undefined;
    return payload["apiKey"];
  }

  get(): PublicModelSettings {
    let settings = DEFAULT_SETTINGS;
    if (existsSync(this.#settingsPath)) {
      const parsed = JSON.parse(readFileSync(this.#settingsPath, "utf8")) as unknown;
      settings = normalizeModelSettings(parsed, false);
    }
    return { ...settings, hasApiKey: existsSync(this.#credentialPath) };
  }

  save(value: unknown): PublicModelSettings {
    const input = record(value);
    if (input === undefined) throw new Error("Model settings must be an object.");
    const settings = normalizeModelSettings(input);
    const apiKey = input["apiKey"];
    const clearApiKey = input["clearApiKey"] === true;
    const previousBaseUrl = this.get().baseUrl;
    if (clearApiKey && typeof apiKey === "string" && apiKey.trim() !== "") {
      throw new Error("Choose either replacing or clearing the API key.");
    }
    if (apiKey !== undefined && typeof apiKey !== "string") throw new Error("Model API key must be a string.");
    let encrypted: Buffer | undefined;
    if (typeof apiKey === "string" && apiKey.trim() !== "") {
      if (apiKey.length > 8_192) throw new Error("Model API key is too long.");
      if (!this.#cipher.isAvailable()) throw new Error("Operating-system credential encryption is unavailable.");
      encrypted = this.#cipher.encrypt(JSON.stringify({ baseUrl: settings.baseUrl, apiKey: apiKey.trim() }));
    }
    this.#invalidateGeneration();
    if (encrypted !== undefined) {
      this.#writeAtomic(this.#credentialPath, encrypted);
    } else if (clearApiKey) {
      rmSync(this.#credentialPath, { force: true });
    } else if (settings.baseUrl !== previousBaseUrl) {
      rmSync(this.#credentialPath, { force: true });
    }
    this.#writeAtomic(this.#settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
    rmSync(this.#accountSourcePath, { force: true });
    return { ...settings, hasApiKey: existsSync(this.#credentialPath) };
  }

  usesAccountSource(): boolean {
    return existsSync(this.#accountSourcePath);
  }

  usesCopilotSource(): boolean {
    return this.usesAccountSource() && readFileSync(this.#accountSourcePath, "utf8").trim() === "github-copilot";
  }

  setAccountSource(enabled: boolean, provider?: "github-copilot"): void {
    const previous = this.usesAccountSource() ? readFileSync(this.#accountSourcePath, "utf8").trim() : undefined;
    if (previous === (enabled ? provider ?? "account" : undefined)) return;
    this.#invalidateGeneration();
    if (enabled) this.#writeAtomic(this.#accountSourcePath, `${provider ?? "account"}\n`);
    else rmSync(this.#accountSourcePath, { force: true });
  }

  resolve(): ResolvedModelSettings {
    const settings = this.get();
    const validated = normalizeModelSettings(settings);
    const apiKey = this.apiKey(validated.baseUrl);
    return apiKey === undefined ? validated : { ...validated, apiKey };
  }

  apiKey(baseUrl = this.get().baseUrl): string | undefined {
    return this.#credentialFor(baseUrl);
  }
}

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { lookup } from "node:dns/promises";
import { createGenerationFetch } from "./generation-fetch.js";
import { isPublicResearchAddress } from "./research-url-importer.js";

export type ModelConnectionProtocol = "openai-responses" | "openai-chat-completions";

export interface ModelConnectionDraft {
  protocol: ModelConnectionProtocol;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  apiKey?: string;
  clearApiKey?: true;
}

export interface ModelConnectionNormalizationOptions {
  requireModel: boolean;
  allowLoopbackHttp: boolean;
}

export interface EncryptedModelCredential extends Record<string, unknown> {
  version: 1;
  keyId: string;
  nonce: string;
  ciphertext: string;
  authenticationTag: string;
}

export interface PublicModelConnection {
  version: number;
  protocol: ModelConnectionProtocol;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  hasApiKey: boolean;
  verifiedAt: string;
  updatedAt: string;
}

export interface ModelConnectionProbeResult {
  models: string[];
  model: string;
  message: string;
}

export type ModelEndpointResolver = (hostname: string) => Promise<ReadonlyArray<{ address: string; family: number }>>;

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function closed(value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const unexpected = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unexpected.length > 0) throw new Error(`${label} contains unsupported field ${unexpected[0]}.`);
}

function normalizedBaseUrl(value: unknown, allowLoopbackHttp: boolean): string {
  if (typeof value !== "string" || value.length > 2_048) throw new Error("Model base URL is invalid.");
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("Model base URL must be an absolute URL.");
  }
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  if (
    (url.protocol !== "https:" && !(allowLoopbackHttp && loopback && url.protocol === "http:"))
    || url.username !== ""
    || url.password !== ""
    || url.search !== ""
    || url.hash !== ""
  ) {
    throw new Error("Model base URL must use HTTPS, or loopback HTTP when local, without credentials, query, or fragment.");
  }
  return url.toString().replace(/\/$/u, "");
}

export function normalizeModelConnectionDraft(
  value: unknown,
  options: ModelConnectionNormalizationOptions,
): ModelConnectionDraft {
  const input = record(value, "Model connection");
  closed(input, ["protocol", "baseUrl", "model", "timeoutMs", "apiKey", "clearApiKey"], "Model connection");
  const protocol = input["protocol"];
  if (protocol !== "openai-responses" && protocol !== "openai-chat-completions") {
    throw new Error("Model protocol is unsupported.");
  }
  const modelValue = input["model"];
  if (typeof modelValue !== "string" || modelValue.length > 160) throw new Error("Model ID is invalid.");
  const model = modelValue.trim();
  if (options.requireModel && model === "") throw new Error("Model ID is required.");
  const timeoutMs = input["timeoutMs"];
  if (!Number.isSafeInteger(timeoutMs) || (timeoutMs as number) < 5_000 || (timeoutMs as number) > 300_000) {
    throw new Error("Model timeout must be from 5 to 300 seconds.");
  }
  const apiKeyValue = input["apiKey"];
  if (apiKeyValue !== undefined && (typeof apiKeyValue !== "string" || apiKeyValue.length > 8_192)) {
    throw new Error("Model API key is invalid.");
  }
  const apiKey = typeof apiKeyValue === "string" && apiKeyValue.trim() !== "" ? apiKeyValue.trim() : undefined;
  const clearApiKey = input["clearApiKey"];
  if (clearApiKey !== undefined && clearApiKey !== true) throw new Error("clearApiKey must be true when supplied.");
  if (apiKey !== undefined && clearApiKey === true) throw new Error("Choose either replacing or clearing the API key.");
  return {
    protocol,
    baseUrl: normalizedBaseUrl(input["baseUrl"], options.allowLoopbackHttp),
    model,
    timeoutMs: timeoutMs as number,
    ...(apiKey === undefined ? {} : { apiKey }),
    ...(clearApiKey === true ? { clearApiKey: true as const } : {}),
  };
}

export function modelCredentialAad(input: {
  tenantId: string;
  actorId: string;
  protocol: ModelConnectionProtocol;
  baseUrl: string;
}): Buffer {
  return Buffer.from(JSON.stringify([input.tenantId, input.actorId, input.protocol, input.baseUrl]), "utf8");
}

export async function probeModelConnection(
  connection: Pick<ModelConnectionDraft, "protocol" | "baseUrl" | "model" | "timeoutMs" | "apiKey">,
  fetchImpl: typeof fetch = fetch,
  options: { requirePublicAddress?: boolean } = {},
): Promise<ModelConnectionProbeResult> {
  const authorizationHeaders: Record<string, string> = connection.apiKey === undefined
    ? {}
    : { authorization: `Bearer ${connection.apiKey}` };
  const signal = () => AbortSignal.timeout(Math.min(connection.timeoutMs, 30_000));
  const transport = options.requirePublicAddress
    ? createGenerationFetch(fetchImpl, { requirePublicAddress: true })
    : undefined;
  const doFetch = transport?.fetch ?? fetchImpl;
  try {
    const modelResponse = await doFetch(`${connection.baseUrl}/models`, {
      headers: authorizationHeaders,
      redirect: "error",
      signal: signal(),
    });
    if (!modelResponse.ok) throw new Error(`Model endpoint returned HTTP ${modelResponse.status}.`);
    const payload = record(await modelResponse.json(), "Model list response");
    const values = Array.isArray(payload["data"]) ? payload["data"] : [];
    const models = [...new Set(values.flatMap((value) => {
      if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
      const id = (value as Record<string, unknown>)["id"];
      return typeof id === "string" && id.trim() !== "" ? [id.trim()] : [];
    }))].slice(0, 200);
    const model = connection.model || models[0];
    if (model === undefined) throw new Error("Model endpoint returned no models. Enter a model ID before testing generation.");
    const responsesProtocol = connection.protocol === "openai-responses";
    const generationResponse = await doFetch(`${connection.baseUrl}/${responsesProtocol ? "responses" : "chat/completions"}`, {
      method: "POST",
      headers: { ...authorizationHeaders, "content-type": "application/json" },
      body: JSON.stringify(responsesProtocol ? {
        model,
        input: "Reply with OK.",
        max_output_tokens: 32,
        store: false,
      } : {
        model,
        messages: [{ role: "user", content: "Reply with OK." }],
        max_tokens: 32,
      }),
      redirect: "error",
      signal: signal(),
    });
    if (!generationResponse.ok) throw new Error(`Model generation endpoint returned HTTP ${generationResponse.status}.`);
    return {
      models,
      model,
      message: `Connected. Verified ${responsesProtocol ? "Responses API" : "Chat Completions"} generation with ${model}.`,
    };
  } finally {
    await transport?.close();
  }
}

export async function assertPublicModelEndpoint(
  baseUrl: string,
  resolve: ModelEndpointResolver = async (hostname) => lookup(hostname, { all: true, verbatim: true }),
): Promise<void> {
  const hostname = new URL(baseUrl).hostname.replace(/^\[|\]$/gu, "");
  const addresses = await resolve(hostname);
  if (addresses.length === 0 || addresses.some(({ address, family }) => !isPublicResearchAddress(address, family))) {
    throw new Error("Hosted model endpoints must resolve only to public network addresses.");
  }
}

function decodedBase64Url(value: unknown, label: string): Buffer {
  if (typeof value !== "string" || value === "" || !/^[A-Za-z0-9_-]+$/u.test(value)) {
    throw new Error(`Encrypted model credential ${label} is invalid.`);
  }
  return Buffer.from(value, "base64url");
}

export class ModelCredentialCipher {
  readonly #key: Buffer;
  readonly #keyId: string;

  constructor(key: Uint8Array) {
    if (key.byteLength !== 32) throw new Error("Model credential encryption key must contain exactly 32 bytes.");
    this.#key = Buffer.from(key);
    this.#keyId = createHash("sha256").update(this.#key).digest("base64url").slice(0, 16);
  }

  encrypt(apiKey: string, aad: Uint8Array): EncryptedModelCredential {
    if (apiKey.trim() === "") throw new Error("Model API key must be non-empty before encryption.");
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key, nonce);
    cipher.setAAD(Buffer.from(aad));
    const ciphertext = Buffer.concat([cipher.update(apiKey, "utf8"), cipher.final()]);
    return {
      version: 1,
      keyId: this.#keyId,
      nonce: nonce.toString("base64url"),
      ciphertext: ciphertext.toString("base64url"),
      authenticationTag: cipher.getAuthTag().toString("base64url"),
    };
  }

  decrypt(value: unknown, aad: Uint8Array): string {
    const envelope = record(value, "Encrypted model credential");
    closed(envelope, ["version", "keyId", "nonce", "ciphertext", "authenticationTag"], "Encrypted model credential");
    if (envelope["version"] !== 1 || envelope["keyId"] !== this.#keyId) {
      throw new Error("Encrypted model credential uses an unavailable key version.");
    }
    const nonce = decodedBase64Url(envelope["nonce"], "nonce");
    const ciphertext = decodedBase64Url(envelope["ciphertext"], "ciphertext");
    const authenticationTag = decodedBase64Url(envelope["authenticationTag"], "authentication tag");
    if (nonce.byteLength !== 12 || authenticationTag.byteLength !== 16) {
      throw new Error("Encrypted model credential has invalid authenticated-encryption bounds.");
    }
    const decipher = createDecipheriv("aes-256-gcm", this.#key, nonce);
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(authenticationTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  }
}

export async function loadModelCredentialCipher(path: string): Promise<ModelCredentialCipher> {
  const bytes = await readFile(path);
  if (bytes.byteLength === 32) return new ModelCredentialCipher(bytes);
  const encoded = bytes.toString("utf8").trim();
  if (!/^[A-Za-z0-9_-]{43}$/u.test(encoded)) {
    throw new Error("Model credential encryption key file must contain 32 raw bytes or canonical unpadded base64url.");
  }
  const key = Buffer.from(encoded, "base64url");
  if (key.byteLength !== 32 || key.toString("base64url") !== encoded) {
    throw new Error("Model credential encryption key file is invalid.");
  }
  return new ModelCredentialCipher(key);
}

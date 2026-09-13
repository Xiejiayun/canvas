import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import type { CopilotClient, CopilotClientOptions, CopilotSession, SessionConfig, Tool } from "@github/copilot-sdk";

import {
  AESTHETIC_SYSTEM_PROMPT,
  DIAGRAM_SCHEMA,
  UI_SCHEMA,
  buildDocument,
  prototypeGenerationRepair,
  prototypeGenerationRequest,
  type PrototypeGenerationInput,
  type PrototypeGenerationProvider,
  type PrototypeGenerationResult,
} from "./prototype-generation-provider.js";

export type CopilotSdkSession = Pick<CopilotSession, "sessionId" | "sendAndWait" | "abort" | "disconnect">;
export type CopilotSdkClient = Pick<CopilotClient, "start" | "stop" | "forceStop" | "deleteSession" | "listModels"> & {
  createSession(config: SessionConfig): Promise<CopilotSdkSession>;
};

export interface CopilotConnectionOptions {
  tokenProvider: () => Promise<string>;
  timeoutMs: number;
  signal?: AbortSignal;
  createClient?: (options: CopilotClientOptions) => CopilotSdkClient;
}

export interface CopilotPrototypeGenerationProviderOptions extends CopilotConnectionOptions {
  model: string;
}

const SUBMIT_TOOL = "submit_canvas_artifact";
const CLEANUP_TIMEOUT_MS = 2_000;
const PROCESS_ENV_KEYS = new Set([
  "PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "TEMP", "TMP", "TMPDIR",
  "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "ALL_PROXY",
]);

class CopilotFailure extends Error {}

function isolatedEnvironment(directory: string): Record<string, string | undefined> {
  const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => PROCESS_ENV_KEYS.has(key.toUpperCase())));
  return { ...environment, HOME: directory, USERPROFILE: directory, APPDATA: directory, LOCALAPPDATA: directory };
}

async function removeIsolatedDirectory(directory: string): Promise<void> {
  // Only remove a task-owned directory returned by mkdtemp under the OS temporary directory.
  if (dirname(resolve(directory)) !== resolve(tmpdir())) throw new CopilotFailure("GitHub Copilot session cleanup failed");
  await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

function waitFor<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolveOperation, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve().then(operation).then(resolveOperation, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

async function cleanupWithin(operation: () => Promise<unknown>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(operation).then(() => true, () => false),
      new Promise<false>((resolveTimeout) => { timer = setTimeout(() => resolveTimeout(false), CLEANUP_TIMEOUT_MS); }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

interface CopilotOperation {
  client: CopilotSdkClient;
  createSession(config: SessionConfig): Promise<CopilotSdkSession>;
  wait<T>(operation: () => Promise<T>): Promise<T>;
  remainingMs(): number;
}

async function withCopilot<T>(options: CopilotConnectionOptions, operation: (context: CopilotOperation) => Promise<T>): Promise<T> {
  if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs <= 0) throw new CopilotFailure("GitHub Copilot timeout must be a positive integer");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new CopilotFailure("GitHub Copilot request timed out")), options.timeoutMs);
  const cancel = () => controller.abort(new CopilotFailure("GitHub Copilot request was cancelled"));
  options.signal?.addEventListener("abort", cancel, { once: true });
  if (options.signal?.aborted) cancel();
  const expiresAt = Date.now() + options.timeoutMs;
  let directory: string | undefined;
  let client: CopilotSdkClient | undefined;
  let session: CopilotSdkSession | undefined;
  let closed = false;
  let succeeded = false;
  try {
    const token = (await waitFor(options.tokenProvider, controller.signal)).trim();
    if (token.length === 0) throw new CopilotFailure("GitHub Copilot is not connected");
    directory = await mkdtemp(join(tmpdir(), "canvas-copilot-"));
    controller.signal.throwIfAborted();
    const clientConfiguration: CopilotClientOptions = {
      mode: "empty",
      gitHubToken: token,
      useLoggedInUser: false,
      baseDirectory: directory,
      workingDirectory: directory,
      env: isolatedEnvironment(directory),
      logLevel: "none",
      builtinPluginDirectories: [],
      clientInfo: { applicationName: "Canvas" },
    };
    client = await waitFor(async () => {
      if (options.createClient !== undefined) return options.createClient(clientConfiguration);
      const { CopilotClient } = await import("@github/copilot-sdk");
      controller.signal.throwIfAborted();
      return new CopilotClient(clientConfiguration);
    }, controller.signal);
    const ownedClient = client;
    await waitFor(async () => {
      await ownedClient.start();
      if (closed) {
        await ownedClient.forceStop();
        await removeIsolatedDirectory(directory!);
      }
    }, controller.signal);
    const result = await operation({
      client,
      wait: (pending) => waitFor(pending, controller.signal),
      remainingMs: () => Math.max(1, expiresAt - Date.now()),
      createSession: (configuration) => waitFor(async () => {
        const created = await ownedClient.createSession({
          ...configuration,
          workingDirectory: directory!,
          configDirectory: directory!,
          enableConfigDiscovery: false,
          enableSessionTelemetry: false,
          onPermissionRequest: () => ({ kind: "reject", feedback: "Only Canvas artifact submission is available." }),
          mcpServers: {},
          skillDirectories: [],
          pluginDirectories: [],
          instructionDirectories: [],
          customAgents: [],
          infiniteSessions: { enabled: false },
          memory: { enabled: false },
        });
        if (closed) {
          await cleanupWithin(() => created.disconnect());
          await cleanupWithin(() => ownedClient.forceStop());
          await removeIsolatedDirectory(directory!);
          throw new CopilotFailure("GitHub Copilot request was cancelled");
        }
        session = created;
        return created;
      }, controller.signal),
    });
    controller.signal.throwIfAborted();
    succeeded = true;
    return result;
  } catch (error) {
    if (controller.signal.aborted) throw controller.signal.reason;
    if (error instanceof CopilotFailure) throw error;
    // SDK errors can contain upstream responses, subprocess output, or credentials.
    throw new CopilotFailure("GitHub Copilot request failed. Reconnect GitHub Copilot and try again.");
  } finally {
    closed = true;
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", cancel);
    let cleanupFailed = false;
    if (session !== undefined) {
      if (!succeeded) await cleanupWithin(() => session!.abort());
      await cleanupWithin(() => session!.disconnect());
      if (client !== undefined) await cleanupWithin(() => client!.deleteSession(session!.sessionId));
    }
    if (client !== undefined) {
      const stopped = await cleanupWithin(async () => {
        const errors = await client!.stop();
        if (errors.length > 0) throw new Error("Copilot shutdown failed");
      });
      if (!stopped) cleanupFailed = !await cleanupWithin(() => client!.forceStop());
    }
    if (directory !== undefined) {
      try { await removeIsolatedDirectory(directory); }
      catch { cleanupFailed = true; }
    }
    if (cleanupFailed) throw new CopilotFailure("GitHub Copilot session cleanup failed");
  }
}

function terminalJson(content: string | undefined): string {
  return (content ?? "").trim().replace(/^```(?:json)?\s*/u, "").replace(/\s*```$/u, "").trim();
}

export class CopilotPrototypeGenerationProvider implements PrototypeGenerationProvider {
  readonly id = "github-copilot";
  readonly #options: CopilotPrototypeGenerationProviderOptions;

  constructor(options: CopilotPrototypeGenerationProviderOptions) {
    this.#options = options;
  }

  async generate(input: PrototypeGenerationInput & { signal?: AbortSignal }): Promise<PrototypeGenerationResult> {
    if (input.modelId !== undefined && input.modelId !== this.#options.model) {
      throw new CopilotFailure("GitHub Copilot generation must use the model selected in the connection settings");
    }
    const signal = input.signal ?? this.#options.signal;
    return withCopilot({ ...this.#options, ...(signal === undefined ? {} : { signal }) }, async (context) => {
      let document: PrototypeGenerationResult["document"] | undefined;
      let generatedText = "";
      let validationMessage = "No editable artifact was submitted.";
      let submissions = 0;
      const submit: Tool = {
        name: SUBMIT_TOOL,
        description: "Submit the complete editable Canvas artifact. The application validates and saves this graph. This ends the turn.",
        parameters: input.kind === "web" || input.kind === "mobile" ? UI_SCHEMA : DIAGRAM_SCHEMA,
        skipPermission: true,
        defer: "never",
        isTerminal: true,
        handler: (value: unknown) => {
          submissions += 1;
          if (submissions > 2) return { resultType: "failure", textResultForLlm: "Artifact validation attempts exhausted." };
          generatedText = JSON.stringify(value) ?? "";
          try {
            document = buildDocument(value, input);
            return { resultType: "success", textResultForLlm: "Canvas artifact accepted." };
          } catch (error) {
            validationMessage = error instanceof Error ? error.message : "Invalid Canvas artifact.";
            return { resultType: "failure", textResultForLlm: validationMessage };
          }
        },
      };
      const session = await context.createSession({
        model: this.#options.model,
        availableTools: [SUBMIT_TOOL],
        tools: [submit],
        systemMessage: {
          mode: "replace",
          content: `${AESTHETIC_SYSTEM_PROMPT}\nCall ${SUBMIT_TOOL} exactly once with the complete graph. Do not use external tools or return a description instead of the graph.`,
        },
      });
      const requestContext = prototypeGenerationRequest(input);
      let prompt = requestContext;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const response = await context.wait(() => session.sendAndWait({ prompt }, context.remainingMs()));
        if (document !== undefined) return { document, providerId: this.id };
        const content = terminalJson(response?.data.content);
        if (content.length > 0) {
          generatedText = content;
          try { return { document: buildDocument(JSON.parse(content), input), providerId: this.id }; }
          catch (error) { validationMessage = error instanceof Error ? error.message : "Invalid Canvas artifact."; }
        }
        if (submissions >= 2) break;
        prompt = prototypeGenerationRepair(requestContext, validationMessage, generatedText);
      }
      throw new CopilotFailure("GitHub Copilot did not return a valid editable artifact after one repair attempt");
    });
  }
}

export async function listCopilotModels(options: CopilotConnectionOptions): Promise<Array<{ id: string; name: string }>> {
  return withCopilot(options, async (context) => {
    const models = await context.wait(() => context.client.listModels());
    return models.filter((model) => model.policy === undefined || model.policy.state === "enabled")
      .map(({ id, name }) => ({ id, name }));
  });
}

export async function testCopilotConnection(options: CopilotPrototypeGenerationProviderOptions): Promise<void> {
  await withCopilot(options, async (context) => {
    const session = await context.createSession({
      model: options.model,
      availableTools: [],
      tools: [],
      systemMessage: { mode: "replace", content: "This is a connection test. Reply exactly CANVAS_COPILOT_OK." },
    });
    const response = await context.wait(() => session.sendAndWait({ prompt: "Reply exactly CANVAS_COPILOT_OK." }, context.remainingMs()));
    if (response?.data.content.trim() !== "CANVAS_COPILOT_OK") throw new CopilotFailure("GitHub Copilot connection test did not return the expected response");
  });
}

import type { GitHubCopilotApi, GitHubCopilotDraft, GitHubCopilotState } from "../../../product/src/client/github-copilot-client.js";
import { createGitHubCopilotClient } from "../../../product/src/client/github-copilot-client.js";
import { CanvasAccountChangedError, normalizeCanvasAccountOrigin } from "./account-model-client.js";
import type { ModelSettingsStore } from "./model-settings.js";

/** Only Canvas Google credentials cross this boundary; Copilot tokens stay on the server. */
export class DesktopCopilotService implements GitHubCopilotApi {
  readonly #client: GitHubCopilotApi;
  readonly #origin: string;

  constructor(
    origin: string,
    accessToken: () => Promise<string>,
    private readonly settings: ModelSettingsStore,
    private readonly openExternal: (url: string) => Promise<void>,
    fetchImpl: typeof fetch = fetch,
    private readonly currentActor: () => string | undefined = () => undefined,
  ) {
    this.#origin = normalizeCanvasAccountOrigin(origin);
    this.#client = createGitHubCopilotClient(async (path, init) => {
      const actor = currentActor();
      const token = await accessToken();
      this.#assertCurrentAccount(actor);
      const response = await fetchImpl(`${this.#origin}${String(path)}`, {
        ...init,
        credentials: "omit",
        headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: `Bearer ${token}` },
        redirect: "error",
        signal: AbortSignal.timeout(300_000),
      });
      this.#assertCurrentAccount(actor);
      if (response.status === 401) throw new Error("Sign in to Canvas with Google again to use GitHub Copilot.");
      return response;
    });
  }

  #assertCurrentAccount(actor: string | undefined): void {
    if (this.currentActor() !== actor) throw new CanvasAccountChangedError();
  }

  async #forCurrentAccount<T>(operation: () => Promise<T>): Promise<T> {
    const actor = this.currentActor();
    try { return await operation(); }
    finally { this.#assertCurrentAccount(actor); }
  }

  async getConnection(): Promise<GitHubCopilotState> {
    const state = await this.#forCurrentAccount(() => this.#client.getConnection());
    const useAccount = this.settings.usesAccountSource() || this.settings.get().model === "";
    if (useAccount && state.connection.selected && !this.settings.usesCopilotSource()) this.settings.setAccountSource(true, "github-copilot");
    if (!state.connection.selected && this.settings.usesCopilotSource()) this.settings.setAccountSource(true);
    return { ...state, connection: { ...state.connection, selected: useAccount && state.connection.selected } };
  }

  /** Generation preparation reads selection without changing local preferences. */
  readGenerationConnection(): Promise<GitHubCopilotState> {
    return this.#forCurrentAccount(() => this.#client.getConnection());
  }

  async startAuthorization(): Promise<void> {
    // The browser signs into Canvas itself; no credential or authorization code appears in this URL.
    await this.openExternal(`${this.#origin}/?copilotSettings=1`);
  }

  getModels() { return this.#forCurrentAccount(() => this.#client.getModels()); }
  testConnection(connection: GitHubCopilotDraft) { return this.#forCurrentAccount(() => this.#client.testConnection(connection)); }

  async saveConnection(expectedVersion: number, connection: GitHubCopilotDraft): Promise<GitHubCopilotState> {
    const state = await this.#forCurrentAccount(() => this.#client.saveConnection(expectedVersion, connection));
    this.settings.setAccountSource(true, "github-copilot");
    return state;
  }

  async disconnect(expectedVersion: number): Promise<void> {
    await this.#forCurrentAccount(() => this.#client.disconnect(expectedVersion));
    if (this.settings.usesCopilotSource()) this.settings.setAccountSource(false);
  }

  async deactivate(): Promise<void> {
    await this.#forCurrentAccount(() => this.#client.deactivate());
    if (this.settings.usesCopilotSource()) this.settings.setAccountSource(false);
  }
}

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { GitHubCopilotConnection } from "./GitHubCopilotConnection";
import { ModelConnectionDialog } from "./ModelConnectionDialog";
import { createGitHubCopilotClient, type GitHubCopilotState } from "./github-copilot-client";
import { createBrowserModelConnectionClient } from "./model-connection-client";

const CONNECTED: GitHubCopilotState = {
  enabled: true,
  connection: { version: 3, authorized: true, selected: true, githubUser: { id: "123", login: "canvas-user" }, model: "model-1", timeoutMs: 180_000 },
};

describe("GitHub Copilot connection settings", () => {
  it("requires Canvas sign-in before showing GitHub authorization controls", () => {
    const markup = renderToStaticMarkup(<GitHubCopilotConnection api={createGitHubCopilotClient()} accountAvailable={false} initialState={CONNECTED} onChanged={() => undefined} />);
    expect(markup).toContain("Sign in to Canvas with Google before connecting GitHub Copilot.");
    expect(markup).not.toContain(">Connect GitHub<");
    expect(markup).not.toContain('type="password"');
    expect(markup).not.toContain("canvas-user");
  });

  it("shows the connected identity and model controls without a token or API key field", () => {
    const markup = renderToStaticMarkup(<GitHubCopilotConnection api={createGitHubCopilotClient()} accountAvailable initialState={CONNECTED} onChanged={() => undefined} />);
    expect(markup).toContain("canvas-user");
    expect(markup).toContain("Selected for Canvas generation");
    expect(markup).toContain("Copilot model");
    expect(markup).toContain("Reconnect GitHub");
    expect(markup).toContain("Test connection");
    expect(markup).toContain("Use Copilot");
    expect(markup).toContain("Disconnect");
    expect(markup).not.toContain('type="password"');
    expect(markup).not.toContain("Base URL");
    expect(markup).not.toContain("Timeout");
  });

  it("opens the Copilot panel after authorization and keeps the desktop OpenAI dialog unchanged", () => {
    const models = createBrowserModelConnectionClient();
    const web = renderToStaticMarkup(<ModelConnectionDialog open models={models} accountAvailable copilot={createGitHubCopilotClient()} copilotCallback={{ connected: true }} onClose={() => undefined} />);
    expect(web).toContain("GitHub connected. Choose a model");
    expect(web).toContain("Provider");
    expect(web).not.toContain("Base URL");
    const desktop = renderToStaticMarkup(<ModelConnectionDialog open models={models} onClose={() => undefined} />);
    expect(desktop).toContain("Base URL");
    expect(desktop).toContain("API protocol");
    expect(desktop).not.toContain("Timeout");
    expect(desktop).not.toContain("GitHub Copilot");
    expect(desktop).not.toContain(">Provider<");
  });

  it("keeps reconnect and disconnect available for an expired authorization", () => {
    const expired = { ...CONNECTED, connection: { ...CONNECTED.connection, authorized: false } };
    const markup = renderToStaticMarkup(<ModelConnectionDialog open models={createBrowserModelConnectionClient()} accountAvailable copilot={createGitHubCopilotClient()} copilotState={expired} onClose={() => undefined} />);
    expect(markup).toContain("Authorization expired. Reconnect GitHub to continue.");
    expect(markup).toContain("Reconnect GitHub");
    expect(markup).toContain("Disconnect");
    expect(markup).not.toContain("Selected for Canvas generation");
    expect(markup).not.toContain("Copilot model");
    expect(markup).not.toContain("Base URL");
  });

  it("submits signed-in Web settings to the account and reserves local saving for anonymous and desktop sessions", () => {
    const models = createBrowserModelConnectionClient();
    const web = renderToStaticMarkup(<ModelConnectionDialog open models={models} accountAvailable accountOnly copilot={createGitHubCopilotClient()} onClose={() => undefined} />);
    expect(web).toMatch(/<button type="submit"[^>]*>Save to account<\/button>/u);
    expect(web).not.toContain("Save locally");
    const anonymous = renderToStaticMarkup(<ModelConnectionDialog open models={models} copilot={createGitHubCopilotClient()} onClose={() => undefined} />);
    expect(anonymous).toContain("Save locally");
    expect(anonymous).not.toContain("Save to account");
    const desktop = renderToStaticMarkup(<ModelConnectionDialog open models={models} accountAvailable onClose={() => undefined} />);
    expect(desktop).toContain("Save locally");
    expect(desktop).toMatch(/<button type="button"[^>]*>Save to account<\/button>/u);
  });

  it("shows desktop Copilot controls and the matching Google account instruction", () => {
    const markup = renderToStaticMarkup(<ModelConnectionDialog open desktop models={createBrowserModelConnectionClient()} accountAvailable accountId="canvas-actor" accountEmail="person@example.com" copilot={createGitHubCopilotClient()} copilotState={CONNECTED} onClose={() => undefined} />);
    expect(markup).toContain("Provider");
    expect(markup).toContain("Connect in your browser");
    expect(markup).toContain("same Google account (person@example.com)");
    for (const action of ["Refresh connection", "Reconnect GitHub", "Test connection", "Use Copilot", "Disconnect"]) expect(markup).toContain(action);
    expect(markup).not.toContain('type="password"');
    const requested = renderToStaticMarkup(<ModelConnectionDialog open models={createBrowserModelConnectionClient()} copilot={createGitHubCopilotClient()} copilotCallback={{ settings: true }} onConnectAccount={() => undefined} onClose={() => undefined} />);
    expect(requested).toContain("Sign in to Canvas");
    expect(requested).not.toContain("GitHub connected.");
  });
});

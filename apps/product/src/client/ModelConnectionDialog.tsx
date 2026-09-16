import { useEffect, useState, type FormEvent } from "react";
import { CheckCircle2, KeyRound, LoaderCircle, PlugZap, ShieldCheck, X } from "lucide-react";

import { GitHubCopilotConnection } from "./GitHubCopilotConnection";
import "./model-connection.css";
import { saveModelConnection } from "./model-connection-client";
import type { GitHubCopilotApi, GitHubCopilotCallback, GitHubCopilotState } from "./github-copilot-client";
import type {
  AccountModelSettings,
  DesktopModelConnectionResult,
  DesktopModelSettings,
  DesktopModelSettingsDraft,
  ModelConnectionApi,
} from "./desktop-runtime";

const DEFAULT_SETTINGS: DesktopModelSettings = {
  protocol: "openai-responses",
  baseUrl: "",
  model: "",
  timeoutMs: 180_000,
  hasApiKey: false,
};

function signature(draft: DesktopModelSettingsDraft): string {
  return JSON.stringify(draft);
}

export function ModelConnectionDialog({
  open,
  models,
  accountAvailable = false,
  accountOnly = false,
  accountId,
  accountEmail,
  desktop = false,
  onConnectAccount,
  copilot,
  copilotState,
  copilotCallback,
  onCopilotChanged,
  onClose,
  onSaved,
}: {
  open: boolean;
  models: ModelConnectionApi;
  accountAvailable?: boolean;
  accountOnly?: boolean;
  accountId?: string;
  accountEmail?: string;
  desktop?: boolean;
  onConnectAccount?(): void;
  copilot?: GitHubCopilotApi;
  copilotState?: GitHubCopilotState;
  copilotCallback?: GitHubCopilotCallback;
  onCopilotChanged?(state: GitHubCopilotState): void;
  onClose(): void;
  onSaved?(settings: DesktopModelSettings): void;
}) {
  const [chosenProvider, setProvider] = useState<"openai" | "github-copilot">();
  const provider = chosenProvider ?? (copilot !== undefined && (copilotState?.connection.selected || copilotCallback !== undefined) ? "github-copilot" : "openai");
  const [settings, setSettings] = useState<DesktopModelSettings>(DEFAULT_SETTINGS);
  const [apiKey, setApiKey] = useState("");
  const [clearApiKey, setClearApiKey] = useState(false);
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [accountSettings, setAccountSettings] = useState<AccountModelSettings>();
  const [verified, setVerified] = useState<string>();
  const [status, setStatus] = useState<"idle" | "loading" | "testing" | "saving">("loading");
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!open) return;
    let active = true;
    void models.getSettings().then((value) => {
      if (!active) return;
      setSettings(value);
      setApiKey("");
      setClearApiKey(false);
      setVerified(undefined);
      setError(undefined);
      setMessage(undefined);
      setStatus("idle");
    }, (reason: unknown) => {
      if (!active) return;
      setError(reason instanceof Error ? reason.message : "Model settings could not be loaded.");
      setStatus("idle");
    });
    return () => { active = false; };
  }, [models, open]);

  useEffect(() => {
    if (!open || !accountAvailable || models.getAccountSettings === undefined) {
      return;
    }
    let active = true;
    void models.getAccountSettings().then((value) => { if (active) setAccountSettings(value); }, () => undefined);
    return () => { active = false; };
  }, [accountAvailable, models, open]);

  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose, open]);

  if (!open) return null;

  const draft = (nextSettings = settings): DesktopModelSettingsDraft => ({
    protocol: nextSettings.protocol,
    baseUrl: nextSettings.baseUrl,
    model: nextSettings.model,
    timeoutMs: nextSettings.timeoutMs,
    ...(apiKey.trim() === "" ? {} : { apiKey }),
    ...(clearApiKey ? { clearApiKey: true } : {}),
  });
  const changeSettings = (change: (current: DesktopModelSettings) => DesktopModelSettings) => {
    setVerified(undefined);
    setSettings(change);
  };
  const testConnection = () => {
    setStatus("testing");
    setError(undefined);
    setMessage(undefined);
    const candidate = draft();
    void models.testConnection(candidate).then((result: DesktopModelConnectionResult) => {
      setAvailableModels(result.models);
      const nextSettings = settings.model.trim() === "" && result.models[0] !== undefined
        ? { ...settings, model: result.models[0] }
        : settings;
      setSettings(nextSettings);
      setVerified(signature(draft(nextSettings)));
      setMessage(result.message);
      setStatus("idle");
    }, (reason: unknown) => {
      setVerified(undefined);
      setError(reason instanceof Error ? reason.message : "Model connection failed.");
      setStatus("idle");
    });
  };
  const deactivateCopilot = async () => {
    if (copilot === undefined || !accountAvailable || copilotState?.connection.selected !== true) return;
    await copilot.deactivate();
    onCopilotChanged?.(await copilot.getConnection());
  };
  const updateCopilotConnection = (value: GitHubCopilotState) => {
    onCopilotChanged?.(value);
    if (desktop && !value.connection.selected) void models.getSettings().then(setSettings, () => undefined);
  };
  const persist = (scope: "account" | "local") => {
    if (status !== "idle" || verified !== signature(draft())) return;
    setStatus("saving");
    setError(undefined);
    setMessage(undefined);
    void saveModelConnection(models, draft(), scope, deactivateCopilot).then((value) => {
      setSettings(value);
      if (scope === "account") setAccountSettings(value as AccountModelSettings);
      onSaved?.(value);
      setApiKey("");
      setClearApiKey(false);
      setVerified(undefined);
      setMessage(scope === "account" ? "Model connection encrypted and saved to your account." : "Model settings saved securely.");
      setStatus("idle");
    }, (reason: unknown) => {
      setError(reason instanceof Error ? reason.message : "Model settings could not be saved.");
      setStatus("idle");
    });
  };
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    persist(accountOnly ? "account" : "local");
  };
  const saveToAccount = () => {
    persist("account");
  };
  const removeFromAccount = () => {
    if (models.removeAccountSettings === undefined || accountSettings === undefined) return;
    setStatus("saving");
    setError(undefined);
    void models.removeAccountSettings().then(() => {
      setAccountSettings(undefined);
      if (accountOnly) { setSettings(DEFAULT_SETTINGS); onSaved?.(DEFAULT_SETTINGS); }
      setMessage(accountOnly ? "Account model connection removed." : "Account model connection removed. Local settings were kept.");
      setStatus("idle");
    }, (reason: unknown) => {
      setError(reason instanceof Error ? reason.message : "Account model connection could not be removed.");
      setStatus("idle");
    });
  };

  const busy = status !== "idle";
  const currentSignature = signature(draft());
  return <div className="desktop-settings-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="desktop-settings-dialog model-connection-dialog" role="dialog" aria-modal="true" aria-labelledby="model-connection-title">
      <header><div><span><PlugZap size={18} /></span><div><h2 id="model-connection-title">Model connection</h2><p>Choose the model Canvas uses to create.</p></div></div><button type="button" onClick={onClose} aria-label="Close model settings"><X size={17} /></button></header>
      {copilot === undefined ? null : <div className="desktop-account-content model-connection-provider"><label><span>Provider</span><select value={provider} disabled={busy} onChange={(event) => setProvider(event.target.value as typeof provider)}><option value="openai">OpenAI-compatible API</option><option value="github-copilot">GitHub Copilot</option></select></label></div>}
      {provider === "github-copilot" && copilot !== undefined ? <GitHubCopilotConnection key={accountId ?? "anonymous"} api={copilot} accountAvailable={accountAvailable} accountId={accountId} accountEmail={accountEmail} desktop={desktop} onSignIn={onConnectAccount} initialState={copilotState} callback={copilotCallback} onChanged={updateCopilotConnection} /> : <form onSubmit={save}>
        {status === "loading" ? <p className="model-connection-loading" role="status"><LoaderCircle size={15} className="spin" aria-hidden="true" /><span>Loading model settings…</span></p> : null}
        <label><span>API protocol</span><select value={settings.protocol} onChange={(event) => changeSettings((current) => ({ ...current, protocol: event.target.value as DesktopModelSettings["protocol"] }))}><option value="openai-chat-completions">Chat Completions</option><option value="openai-responses">Responses API</option></select><small>Choose the protocol implemented by your model server.</small></label>
        <label><span>Base URL</span><input required type="url" value={settings.baseUrl} onChange={(event) => changeSettings((current) => ({ ...current, baseUrl: event.target.value }))} placeholder="https://provider.example.com/v1" /><small>Loopback HTTP is allowed locally. Remote endpoints must use HTTPS.</small></label>
        <label><span>Model ID</span><input required list="model-connection-options" value={settings.model} onChange={(event) => changeSettings((current) => ({ ...current, model: event.target.value }))} placeholder="Select after testing or enter an ID" /><datalist id="model-connection-options">{availableModels.map((model) => <option key={model} value={model} />)}</datalist></label>
        <label><span>API key <em>optional for keyless local servers</em></span><div className="desktop-secret-input"><KeyRound size={15} /><input type="password" autoComplete="new-password" value={apiKey} disabled={clearApiKey} onChange={(event) => { setVerified(undefined); setApiKey(event.target.value); }} placeholder={settings.hasApiKey ? "Saved securely — enter to replace" : "Enter a key when the provider requires one"} /></div></label>
        {settings.hasApiKey ? <label className="desktop-clear-key"><input type="checkbox" checked={clearApiKey} onChange={(event) => { setVerified(undefined); setClearApiKey(event.target.checked); if (event.target.checked) setApiKey(""); }} />Remove the saved API key</label> : null}
        <div className="desktop-security-note"><ShieldCheck size={16} /><span>The key is never shown after saving and is not included in Canvas documents.</span></div>
        {error === undefined ? null : <p className="desktop-settings-error" role="alert">{error}</p>}
        {message === undefined ? null : <p className="desktop-settings-success" role="status"><CheckCircle2 size={15} />{message}</p>}
        <footer>
          {accountAvailable && accountSettings !== undefined && models.removeAccountSettings !== undefined ? <button type="button" className="secondary" disabled={busy} onClick={removeFromAccount}>{accountOnly ? "Remove account connection" : "Remove account copy"}</button> : null}
          <button type="button" className="secondary" aria-busy={status === "testing"} disabled={busy || settings.baseUrl.trim() === ""} onClick={testConnection}>{status === "testing" ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <PlugZap size={15} />}Test connection</button>
          {accountAvailable && models.saveAccountSettings !== undefined ? <button type={accountOnly ? "submit" : "button"} aria-busy={status === "saving"} disabled={busy || settings.model.trim() === "" || verified !== currentSignature} onClick={accountOnly ? undefined : saveToAccount}>{status === "saving" ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : null}Save to account</button> : null}
          {accountOnly ? null : <button type="submit" aria-busy={status === "saving"} disabled={busy || settings.model.trim() === "" || verified !== currentSignature}>{status === "saving" ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : null}Save locally</button>}
        </footer>
      </form>}
    </section>
  </div>;
}

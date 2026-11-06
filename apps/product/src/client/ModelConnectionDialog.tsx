import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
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

interface ModelConnectionDialogProps {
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
}

export function ModelConnectionDialog(props: ModelConnectionDialogProps) {
  // Closing or changing accounts starts a fresh editing session, including its
  // unsaved credential input and verified draft. Completed requests stay scoped
  // to the session that initiated them.
  return props.open ? <ModelConnectionSession key={JSON.stringify([props.accountId, props.accountAvailable, props.accountOnly, props.desktop])} {...props} /> : null;
}

function ModelConnectionSession({
  open, models, accountAvailable = false, accountOnly = false, accountId, accountEmail,
  desktop = false, onConnectAccount, copilot, copilotState, copilotCallback, onCopilotChanged, onClose, onSaved,
}: ModelConnectionDialogProps) {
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
  const [loadedModels, setLoadedModels] = useState<ModelConnectionApi>();
  const requestVersion = useRef(0);
  const operationPending = useRef(false);
  const webDialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (desktop) return;
    const dialog = webDialog.current, previousFocus = document.activeElement;
    dialog?.showModal();
    closeButton.current?.focus();
    return () => {
      dialog?.close();
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, [desktop]);
  useLayoutEffect(() => {
    requestVersion.current += 1;
    operationPending.current = false;
    return () => { requestVersion.current += 1; };
  }, [models]);
  const currentRequest = () => {
    const version = requestVersion.current;
    return () => version === requestVersion.current;
  };

  useEffect(() => {
    if (!open) return;
    let active = true;
    void models.getSettings().then((value) => {
      if (!active) return;
      setSettings(value);
      setApiKey("");
      setClearApiKey(false);
      setAvailableModels([]);
      setVerified(undefined);
      setError(undefined);
      setMessage(undefined);
      setStatus("idle");
      setLoadedModels(models);
    }, (reason: unknown) => {
      if (!active) return;
      setSettings(DEFAULT_SETTINGS);
      setApiKey("");
      setClearApiKey(false);
      setAvailableModels([]);
      setVerified(undefined);
      setError(reason instanceof Error ? reason.message : "Model settings could not be loaded.");
      setStatus("idle");
      setLoadedModels(models);
    });
    return () => { active = false; };
  }, [models, open]);

  useEffect(() => {
    if (!open || !accountAvailable || models.getAccountSettings === undefined) {
      return;
    }
    let active = true;
    const isCurrent = currentRequest();
    void models.getAccountSettings().then((value) => { if (active && isCurrent()) setAccountSettings(value); }, reason => {
      if (active && isCurrent()) setError(reason instanceof Error ? reason.message : "Account model settings could not be loaded.");
    });
    return () => { active = false; };
  }, [accountAvailable, models, open]);

  useEffect(() => {
    if (!open || !desktop) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [desktop, onClose, open]);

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
    if (loadedModels !== models || status !== "idle" || operationPending.current) return;
    const isCurrent = currentRequest();
    operationPending.current = true;
    setStatus("testing");
    setError(undefined);
    setMessage(undefined);
    const candidate = draft();
    void models.testConnection(candidate).then((result: DesktopModelConnectionResult) => {
      if (!isCurrent()) return;
      setAvailableModels(result.models);
      const nextSettings = settings.model.trim() === "" && result.models[0] !== undefined
        ? { ...settings, model: result.models[0] }
        : settings;
      setSettings(nextSettings);
      setVerified(signature(draft(nextSettings)));
      setMessage(result.message);
      setStatus("idle");
      operationPending.current = false;
    }, (reason: unknown) => {
      if (!isCurrent()) return;
      setVerified(undefined);
      setError(reason instanceof Error ? reason.message : "Model connection failed.");
      setStatus("idle");
      operationPending.current = false;
    });
  };
  const deactivateCopilot = async (isCurrent: () => boolean) => {
    if (!isCurrent() || copilot === undefined || !accountAvailable || copilotState?.connection.selected !== true) return;
    await copilot.deactivate();
    if (!isCurrent()) return;
    const connection = await copilot.getConnection();
    if (isCurrent()) onCopilotChanged?.(connection);
  };
  const updateCopilotConnection = (value: GitHubCopilotState) => {
    onCopilotChanged?.(value);
    const isCurrent = currentRequest();
    if (desktop && !value.connection.selected) void models.getSettings().then(settings => { if (isCurrent()) setSettings(settings); }, reason => {
      if (isCurrent()) setError(reason instanceof Error ? reason.message : "Model settings could not be loaded.");
    });
  };
  const persist = (scope: "account" | "local") => {
    if (loadedModels !== models || status !== "idle" || operationPending.current || verified !== signature(draft())) return;
    requestVersion.current += 1;
    const isCurrent = currentRequest();
    operationPending.current = true;
    setStatus("saving");
    setError(undefined);
    setMessage(undefined);
    void saveModelConnection(models, draft(), scope, () => deactivateCopilot(isCurrent)).then((value) => {
      if (!isCurrent()) return;
      setSettings(value);
      if (scope === "account") setAccountSettings(value as AccountModelSettings);
      onSaved?.(value);
      setApiKey("");
      setClearApiKey(false);
      setVerified(undefined);
      setMessage(scope === "account" ? "Model connection encrypted and saved to your account." : "Model settings saved securely.");
      setStatus("idle");
      operationPending.current = false;
    }, (reason: unknown) => {
      if (!isCurrent()) return;
      setError(reason instanceof Error ? reason.message : "Model settings could not be saved.");
      setStatus("idle");
      operationPending.current = false;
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
    if (loadedModels !== models || status !== "idle" || operationPending.current || models.removeAccountSettings === undefined || accountSettings === undefined) return;
    requestVersion.current += 1;
    const isCurrent = currentRequest();
    operationPending.current = true;
    setStatus("saving");
    setError(undefined);
    void models.removeAccountSettings().then(() => {
      if (!isCurrent()) return;
      setAccountSettings(undefined);
      if (accountOnly) { setSettings(DEFAULT_SETTINGS); onSaved?.(DEFAULT_SETTINGS); }
      setMessage(accountOnly ? "Account model connection removed." : "Account model connection removed. Local settings were kept.");
      setStatus("idle");
      operationPending.current = false;
    }, (reason: unknown) => {
      if (!isCurrent()) return;
      setError(reason instanceof Error ? reason.message : "Account model connection could not be removed.");
      setStatus("idle");
      operationPending.current = false;
    });
  };

  const busy = loadedModels !== models || status !== "idle";
  const currentSignature = signature(draft());
  const content = <section className="desktop-settings-dialog model-connection-dialog" role={desktop ? "dialog" : undefined} aria-modal={desktop || undefined} aria-labelledby="model-connection-title">
      <header><div><span><PlugZap size={18} /></span><div><h2 id="model-connection-title">Model connection</h2><p>Choose the model Canvas uses to create.</p></div></div><button ref={closeButton} type="button" onClick={onClose} aria-label="Close model settings"><X size={17} /></button></header>
      {copilot === undefined ? null : <div className="desktop-account-content model-connection-provider"><label><span>Provider</span><select value={provider} disabled={busy} onChange={(event) => setProvider(event.target.value as typeof provider)}><option value="openai">OpenAI-compatible API</option><option value="github-copilot">GitHub Copilot</option></select></label></div>}
      {provider === "github-copilot" && copilot !== undefined ? <GitHubCopilotConnection key={accountId ?? "anonymous"} api={copilot} accountAvailable={accountAvailable} accountId={accountId} accountEmail={accountEmail} desktop={desktop} onSignIn={onConnectAccount} initialState={copilotState} callback={copilotCallback} onChanged={updateCopilotConnection} /> : <form onSubmit={save}>
        {loadedModels !== models || status === "loading" ? <p className="model-connection-loading" role="status"><LoaderCircle size={15} className="spin" aria-hidden="true" /><span>Loading model settings…</span></p> : null}
        <label><span>API protocol</span><select disabled={busy} value={settings.protocol} onChange={(event) => changeSettings((current) => ({ ...current, protocol: event.target.value as DesktopModelSettings["protocol"] }))}><option value="openai-chat-completions">Chat Completions</option><option value="openai-responses">Responses API</option></select><small>Choose the protocol implemented by your model server.</small></label>
        <label><span>Base URL</span><input disabled={busy} required type="url" value={settings.baseUrl} onChange={(event) => changeSettings((current) => ({ ...current, baseUrl: event.target.value }))} placeholder="https://provider.example.com/v1" /><small>Loopback HTTP is allowed locally. Remote endpoints must use HTTPS.</small></label>
        <label><span>Model ID</span><input disabled={busy} required list="model-connection-options" value={settings.model} onChange={(event) => changeSettings((current) => ({ ...current, model: event.target.value }))} placeholder="Select after testing or enter an ID" /><datalist id="model-connection-options">{availableModels.map((model) => <option key={model} value={model} />)}</datalist></label>
        <label><span>API key <em>optional for keyless local servers</em></span><div className="desktop-secret-input"><KeyRound size={15} /><input type="password" autoComplete="new-password" value={apiKey} disabled={busy || clearApiKey} onChange={(event) => { setVerified(undefined); setApiKey(event.target.value); }} placeholder={settings.hasApiKey ? "Saved securely — enter to replace" : "Enter a key when the provider requires one"} /></div></label>
        {settings.hasApiKey ? <label className="desktop-clear-key"><input type="checkbox" disabled={busy} checked={clearApiKey} onChange={(event) => { setVerified(undefined); setClearApiKey(event.target.checked); if (event.target.checked) setApiKey(""); }} />Remove the saved API key</label> : null}
        <div className="desktop-security-note"><ShieldCheck size={16} /><span>The key is never shown after saving and is not included in Canvas documents.</span></div>
        {error === undefined ? null : <p className="desktop-settings-error" role="alert">{error}</p>}
        {message === undefined ? null : <p className="desktop-settings-success" role="status"><CheckCircle2 size={15} />{message}</p>}
        {status === "saving" ? <p className="copilot-connection-description" role="status">Closing this window does not cancel a submitted change. Reopen settings to check its saved state.</p> : null}
        <footer>
          {accountAvailable && accountSettings !== undefined && models.removeAccountSettings !== undefined ? <button type="button" className="secondary" disabled={busy} onClick={removeFromAccount}>{accountOnly ? "Remove account connection" : "Remove account copy"}</button> : null}
          <button type="button" className="secondary" aria-busy={status === "testing"} disabled={busy || settings.baseUrl.trim() === ""} onClick={testConnection}>{status === "testing" ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <PlugZap size={15} />}Test connection</button>
          {accountAvailable && models.saveAccountSettings !== undefined ? <button type={accountOnly ? "submit" : "button"} aria-busy={status === "saving"} disabled={busy || settings.model.trim() === "" || verified !== currentSignature} onClick={accountOnly ? undefined : saveToAccount}>{status === "saving" ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : null}Save to account</button> : null}
          {accountOnly ? null : <button type="submit" aria-busy={status === "saving"} disabled={busy || settings.model.trim() === "" || verified !== currentSignature}>{status === "saving" ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : null}Save locally</button>}
        </footer>
      </form>}
    </section>;
  return desktop
    ? <div className="desktop-settings-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>{content}</div>
    : <dialog ref={webDialog} className="desktop-settings-backdrop model-connection-web-backdrop" aria-labelledby="model-connection-title"
      onCancel={event => { event.preventDefault(); onClose(); }} onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>{content}</dialog>;
}

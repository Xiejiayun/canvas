import { useEffect, useRef, useState, type FormEvent } from "react";
import { CheckCircle2, ExternalLink, LoaderCircle, PlugZap, RefreshCw, ShieldCheck, UserRound } from "lucide-react";

import { createGitHubCopilotRefresh, startGitHubCopilotAuthorization, type GitHubCopilotApi, type GitHubCopilotCallback, type GitHubCopilotDraft, type GitHubCopilotModel, type GitHubCopilotState } from "./github-copilot-client";

export function GitHubCopilotConnection({ api, accountAvailable, accountId, accountEmail, desktop = false, initialState, callback, onSignIn, onChanged }: {
  api: GitHubCopilotApi;
  accountAvailable: boolean;
  accountId?: string;
  accountEmail?: string;
  desktop?: boolean;
  initialState?: GitHubCopilotState;
  callback?: GitHubCopilotCallback;
  onSignIn?(): void;
  onChanged(state: GitHubCopilotState): void;
}) {
  const [state, setState] = useState(initialState);
  const [model, setModel] = useState(initialState?.connection.model ?? "");
  const [timeoutMs, setTimeoutMs] = useState(initialState?.connection.timeoutMs ?? 180_000);
  const [models, setModels] = useState<GitHubCopilotModel[]>([]);
  const [status, setStatus] = useState<"loading" | "idle" | "connecting" | "testing" | "saving" | "disconnecting">(accountAvailable ? "loading" : "idle");
  const [verified, setVerified] = useState<string>();
  const [error, setError] = useState(callback !== undefined && "error" in callback ? callback.error : undefined);
  const [message, setMessage] = useState(callback !== undefined && "connected" in callback ? "GitHub connected. Choose a model, test it, and save to use Copilot." : undefined);
  const requestVersion = useRef(0);
  const operationPending = useRef(false);
  const focusRefreshUntil = useRef(0);
  const refreshConnection = useRef<ReturnType<typeof createGitHubCopilotRefresh> | undefined>(undefined);

  const apply = (value: GitHubCopilotState) => {
    setState(value);
    setModel(value.connection.model ?? "");
    setTimeoutMs(value.connection.timeoutMs);
    onChanged(value);
  };

  const run = (nextStatus: typeof status, operation: (isCurrent: () => boolean) => Promise<void>) => {
    const version = requestVersion.current;
    const isCurrent = () => requestVersion.current === version;
    operationPending.current = true;
    setStatus(nextStatus);
    setError(undefined);
    setMessage(undefined);
    void operation(isCurrent).catch((reason: unknown) => {
      if (isCurrent()) setError(reason instanceof Error ? reason.message : "GitHub Copilot request failed.");
    }).finally(() => { if (isCurrent()) { operationPending.current = false; setStatus("idle"); } });
  };

  useEffect(() => {
    const version = ++requestVersion.current;
    if (!accountAvailable) return;
    const refresher = createGitHubCopilotRefresh(api, {
      onConnection: apply,
      onModels: (available, value) => {
        setModels(available);
        setVerified(undefined);
        if (!value.connection.model?.trim()) setModel(available[0]?.id ?? "");
      },
    });
    refreshConnection.current = refresher;
    operationPending.current = true;
    void refresher.refresh().catch((reason: unknown) => {
      if (requestVersion.current === version) setError(reason instanceof Error ? reason.message : "GitHub Copilot could not be loaded.");
    }).finally(() => {
      if (requestVersion.current === version) { operationPending.current = false; setStatus("idle"); }
    });
    const onFocus = () => {
      if (!desktop || operationPending.current || Date.now() > focusRefreshUntil.current) return;
      run("loading", async () => { await refresher.refreshOnFocus(); });
    };
    if (desktop) window.addEventListener("focus", onFocus);
    return () => {
      if (requestVersion.current === version) requestVersion.current += 1;
      refresher.dispose();
      refreshConnection.current = undefined;
      window.removeEventListener("focus", onFocus);
    };
  // Sample the parent's callback when this provider panel opens, without reloading on parent state updates.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountAvailable, accountId, api, desktop]);

  const draft: GitHubCopilotDraft = { model: model.trim(), timeoutMs };
  const signature = JSON.stringify(draft);
  const busy = status !== "idle";
  const hasConnection = accountAvailable && (state?.connection.version ?? 0) > 0;
  const authorized = accountAvailable && state?.connection.authorized === true;
  const enabled = state?.enabled === true;
  const valid = draft.model !== "" && Number.isFinite(timeoutMs) && timeoutMs >= 5_000 && timeoutMs <= 300_000;
  const connect = () => run("connecting", async (isCurrent) => {
    if (desktop) focusRefreshUntil.current = Date.now() + 10 * 60_000;
    const result = await startGitHubCopilotAuthorization(api, (url) => window.location.assign(url), isCurrent);
    if (result === "external") setMessage("Complete GitHub authorization in your browser, then return here and refresh the connection.");
  });
  const test = () => run("testing", async (isCurrent) => {
    setVerified(undefined);
    const result = await api.testConnection(draft);
    if (!isCurrent()) return;
    setVerified(signature);
    setMessage(result.message);
  });
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (state === undefined || !valid || verified !== signature) return;
    run("saving", async (isCurrent) => {
      const saved = await api.saveConnection(state.connection.version, draft);
      if (!isCurrent()) return;
      apply(saved);
      setVerified(undefined);
      setMessage("GitHub Copilot is now selected for Canvas generation.");
    });
  };
  const disconnect = () => {
    if (state === undefined) return;
    run("disconnecting", async (isCurrent) => {
      await api.disconnect(state.connection.version);
      if (!isCurrent()) return;
      const disconnected = await api.getConnection();
      if (!isCurrent()) return;
      apply(disconnected);
      setVerified(undefined);
      setModels([]);
      setMessage("GitHub Copilot disconnected from Canvas.");
    });
  };

  return <form onSubmit={save}>
    <div className="desktop-account-intro"><strong>Use your GitHub Copilot subscription</strong><p>Authorize GitHub separately from your Canvas sign-in. Your available models and usage follow your Copilot plan.</p></div>
    {desktop ? <div className="desktop-account-intro"><strong>Connect in your browser</strong><p>Sign in to the Canvas website with the same Google account{accountEmail === undefined ? " as this desktop app" : ` (${accountEmail})`}, then authorize GitHub. Return here and refresh the connection.</p></div> : null}
    {!accountAvailable ? <p className="desktop-settings-error" role="status">Sign in to Canvas with Google before connecting GitHub Copilot.</p> : null}
    {accountAvailable && status === "loading" ? <p role="status"><LoaderCircle size={15} className="spin" />Loading GitHub Copilot…</p> : null}
    {accountAvailable && state !== undefined && !enabled ? <p className="desktop-settings-error" role="status">GitHub Copilot is not configured on this server yet.</p> : null}
    {hasConnection ? <div className="desktop-connected-account"><span><UserRound size={24} /></span><div><small>Connected GitHub account</small><strong>{state?.connection.githubUser?.login ?? "GitHub user"}</strong><p>{!authorized ? "Authorization expired. Reconnect GitHub to continue." : state?.connection.selected ? "Selected for Canvas generation" : "Choose a model and save to use Copilot"}</p></div>{authorized ? <CheckCircle2 size={19} /> : null}</div> : null}
    {accountAvailable && enabled && authorized ? <>
      <label><span>Copilot model</span><select required value={model} disabled={busy} onChange={(event) => { setModel(event.target.value); setVerified(undefined); }}><option value="" disabled>Choose a model</option>{model !== "" && !models.some((entry) => entry.id === model) ? <option value={model}>{model}</option> : null}{models.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</select></label>
      <label><span>Timeout</span><div className="desktop-timeout"><input required type="number" min={5} max={300} disabled={busy} value={Math.round(timeoutMs / 1000)} onChange={(event) => { setTimeoutMs(Number(event.target.value) * 1000); setVerified(undefined); }} /><em>seconds</em></div></label>
    </> : null}
    <div className="desktop-security-note"><ShieldCheck size={16} /><span>GitHub credentials are encrypted on the server and never included in Canvas documents.</span></div>
    {error === undefined ? null : <p className="desktop-settings-error" role="alert">{error}</p>}
    {message === undefined ? null : <p className="desktop-settings-success" role="status"><CheckCircle2 size={15} />{message}</p>}
    <footer style={{ flexWrap: "wrap" }}>
      {!accountAvailable && onSignIn !== undefined ? <button type="button" onClick={onSignIn}>Sign in to Canvas</button> : null}
      {desktop && accountAvailable ? <button type="button" className="secondary" disabled={busy} onClick={() => run("loading", async () => { await refreshConnection.current?.refresh(); })}><RefreshCw size={15} />Refresh connection</button> : null}
      {hasConnection ? <button type="button" className="secondary" disabled={busy} onClick={disconnect}>{status === "disconnecting" ? <LoaderCircle size={15} className="spin" /> : null}Disconnect</button> : null}
      {accountAvailable && enabled ? <button type="button" className="secondary" disabled={busy} onClick={connect}>{status === "connecting" ? <LoaderCircle size={15} className="spin" /> : <ExternalLink size={15} />}{hasConnection ? "Reconnect GitHub" : "Connect GitHub"}</button> : null}
      {accountAvailable && enabled && authorized ? <><button type="button" className="secondary" disabled={busy || !valid} onClick={test}>{status === "testing" ? <LoaderCircle size={15} className="spin" /> : <PlugZap size={15} />}Test connection</button><button type="submit" disabled={busy || !valid || verified !== signature}>{status === "saving" ? <LoaderCircle size={15} className="spin" /> : null}Use Copilot</button></> : null}
    </footer>
  </form>;
}

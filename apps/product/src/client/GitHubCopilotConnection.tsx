import { useEffect, useState, type FormEvent } from "react";
import { CheckCircle2, ExternalLink, LoaderCircle, PlugZap, ShieldCheck, UserRound } from "lucide-react";

import type { GitHubCopilotApi, GitHubCopilotCallback, GitHubCopilotDraft, GitHubCopilotModel, GitHubCopilotState } from "./github-copilot-client";

export function GitHubCopilotConnection({ api, accountAvailable, initialState, callback, onChanged }: {
  api: GitHubCopilotApi;
  accountAvailable: boolean;
  initialState?: GitHubCopilotState;
  callback?: GitHubCopilotCallback;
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

  const apply = (value: GitHubCopilotState) => {
    setState(value);
    setModel(value.connection.model ?? "");
    setTimeoutMs(value.connection.timeoutMs);
    onChanged(value);
  };

  useEffect(() => {
    if (!accountAvailable) return;
    let active = true;
    void (async () => {
      const value = await api.getConnection();
      if (!active) return;
      apply(value);
      if (value.enabled && value.connection.authorized) {
        const available = await api.getModels();
        if (!active) return;
        setModels(available);
        if (!value.connection.model?.trim()) setModel(available[0]?.id ?? "");
      }
    })().catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "GitHub Copilot could not be loaded.");
    }).finally(() => { if (active) setStatus("idle"); });
    return () => { active = false; };
  // Sample the parent's callback when this provider panel opens, without reloading on parent state updates.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountAvailable, api]);

  const run = (nextStatus: typeof status, operation: () => Promise<void>) => {
    setStatus(nextStatus);
    setError(undefined);
    setMessage(undefined);
    void operation().catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : "GitHub Copilot request failed.");
    }).finally(() => setStatus("idle"));
  };
  const draft: GitHubCopilotDraft = { model: model.trim(), timeoutMs };
  const signature = JSON.stringify(draft);
  const busy = status !== "idle";
  const hasConnection = accountAvailable && (state?.connection.version ?? 0) > 0;
  const authorized = accountAvailable && state?.connection.authorized === true;
  const enabled = state?.enabled === true;
  const valid = draft.model !== "" && Number.isFinite(timeoutMs) && timeoutMs >= 5_000 && timeoutMs <= 300_000;
  const connect = () => run("connecting", async () => { window.location.assign(await api.startAuthorization()); });
  const test = () => run("testing", async () => {
    setVerified(undefined);
    const result = await api.testConnection(draft);
    setVerified(signature);
    setMessage(result.message);
  });
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (state === undefined || !valid || verified !== signature) return;
    run("saving", async () => {
      apply(await api.saveConnection(state.connection.version, draft));
      setVerified(undefined);
      setMessage("GitHub Copilot is now selected for Canvas generation.");
    });
  };
  const disconnect = () => {
    if (state === undefined) return;
    run("disconnecting", async () => {
      await api.disconnect(state.connection.version);
      apply(await api.getConnection());
      setVerified(undefined);
      setModels([]);
      setMessage("GitHub Copilot disconnected from Canvas.");
    });
  };

  return <form onSubmit={save}>
    <div className="desktop-account-intro"><strong>Use your GitHub Copilot subscription</strong><p>Authorize GitHub separately from your Canvas sign-in. Your available models and usage follow your Copilot plan.</p></div>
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
    <footer>
      {hasConnection ? <button type="button" className="secondary" disabled={busy} onClick={disconnect}>{status === "disconnecting" ? <LoaderCircle size={15} className="spin" /> : null}Disconnect</button> : null}
      {accountAvailable && enabled ? <button type="button" className="secondary" disabled={busy} onClick={connect}>{status === "connecting" ? <LoaderCircle size={15} className="spin" /> : <ExternalLink size={15} />}{hasConnection ? "Reconnect GitHub" : "Connect GitHub"}</button> : null}
      {accountAvailable && enabled && authorized ? <><button type="button" className="secondary" disabled={busy || !valid} onClick={test}>{status === "testing" ? <LoaderCircle size={15} className="spin" /> : <PlugZap size={15} />}Test connection</button><button type="submit" disabled={busy || !valid || verified !== signature}>{status === "saving" ? <LoaderCircle size={15} className="spin" /> : null}Use Copilot</button></> : null}
    </footer>
  </form>;
}

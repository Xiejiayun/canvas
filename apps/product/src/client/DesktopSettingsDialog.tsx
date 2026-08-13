import { useEffect, useState, type FormEvent } from "react";
import { CheckCircle2, KeyRound, LoaderCircle, PlugZap, ShieldCheck, X } from "lucide-react";

import type { DesktopModelConnectionResult, DesktopModelSettings, DesktopModelSettingsDraft } from "./desktop-runtime";

const DEFAULT_SETTINGS: DesktopModelSettings = {
  protocol: "openai-chat-completions",
  baseUrl: "http://127.0.0.1:11434/v1",
  model: "",
  timeoutMs: 120_000,
  hasApiKey: false,
};

export function DesktopSettingsDialog({ open, onClose, onSaved }: { open: boolean; onClose(): void; onSaved?(settings: DesktopModelSettings): void }) {
  const [settings, setSettings] = useState<DesktopModelSettings>(DEFAULT_SETTINGS);
  const [apiKey, setApiKey] = useState("");
  const [clearApiKey, setClearApiKey] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [status, setStatus] = useState<"idle" | "loading" | "testing" | "saving">("loading");
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!open || window.canvasDesktop === undefined) return;
    void window.canvasDesktop.models.getSettings().then((value) => {
      setSettings(value);
      setApiKey("");
      setClearApiKey(false);
      setStatus("idle");
    }, (reason: unknown) => {
      setError(reason instanceof Error ? reason.message : "Model settings could not be loaded.");
      setStatus("idle");
    });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose, open]);

  if (!open) return null;

  const draft = (): DesktopModelSettingsDraft => ({
    protocol: settings.protocol,
    baseUrl: settings.baseUrl,
    model: settings.model,
    timeoutMs: settings.timeoutMs,
    ...(apiKey.trim() === "" ? {} : { apiKey }),
    ...(clearApiKey ? { clearApiKey: true } : {}),
  });
  const testConnection = () => {
    if (window.canvasDesktop === undefined) return;
    setStatus("testing");
    setError(undefined);
    setMessage(undefined);
    void window.canvasDesktop.models.testConnection(draft()).then((result: DesktopModelConnectionResult) => {
      setModels(result.models);
      if (settings.model.trim() === "" && result.models[0] !== undefined) {
        setSettings((current) => ({ ...current, model: result.models[0]! }));
      }
      setMessage(result.message);
      setStatus("idle");
    }, (reason: unknown) => {
      setError(reason instanceof Error ? reason.message : "Model connection failed.");
      setStatus("idle");
    });
  };
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (window.canvasDesktop === undefined) return;
    setStatus("saving");
    setError(undefined);
    setMessage(undefined);
    void window.canvasDesktop.models.saveSettings(draft()).then((value) => {
      setSettings(value);
      onSaved?.(value);
      setApiKey("");
      setClearApiKey(false);
      setMessage("Model settings saved securely.");
      setStatus("idle");
    }, (reason: unknown) => {
      setError(reason instanceof Error ? reason.message : "Model settings could not be saved.");
      setStatus("idle");
    });
  };

  const busy = status !== "idle";
  return <div className="desktop-settings-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="desktop-settings-dialog" role="dialog" aria-modal="true" aria-labelledby="desktop-settings-title">
      <header><div><span><PlugZap size={18} /></span><div><h2 id="desktop-settings-title">Model connection</h2><p>Use a local or hosted OpenAI-compatible API.</p></div></div><button type="button" onClick={onClose} aria-label="Close model settings"><X size={17} /></button></header>
      <form onSubmit={save}>
        <label><span>API protocol</span><select value={settings.protocol} onChange={(event) => setSettings((current) => ({ ...current, protocol: event.target.value as DesktopModelSettings["protocol"] }))}><option value="openai-chat-completions">Chat Completions</option><option value="openai-responses">Responses API</option></select><small>Choose the protocol implemented by your model server.</small></label>
        <label><span>Base URL</span><input required type="url" value={settings.baseUrl} onChange={(event) => setSettings((current) => ({ ...current, baseUrl: event.target.value }))} placeholder="http://127.0.0.1:11434/v1" /><small>Loopback HTTP is allowed. Remote endpoints must use HTTPS.</small></label>
        <label><span>Model ID</span><input required list="desktop-model-options" value={settings.model} onChange={(event) => setSettings((current) => ({ ...current, model: event.target.value }))} placeholder="Select after testing or enter an ID" /><datalist id="desktop-model-options">{models.map((model) => <option key={model} value={model} />)}</datalist></label>
        <label><span>Timeout</span><div className="desktop-timeout"><input required type="number" min={5} max={300} value={Math.round(settings.timeoutMs / 1000)} onChange={(event) => setSettings((current) => ({ ...current, timeoutMs: Number(event.target.value) * 1000 }))} /><em>seconds</em></div></label>
        <label><span>API key <em>optional for local servers</em></span><div className="desktop-secret-input"><KeyRound size={15} /><input type="password" autoComplete="new-password" value={apiKey} disabled={clearApiKey} onChange={(event) => setApiKey(event.target.value)} placeholder={settings.hasApiKey ? "Saved securely — enter to replace" : "No key required for most local servers"} /></div></label>
        {settings.hasApiKey ? <label className="desktop-clear-key"><input type="checkbox" checked={clearApiKey} onChange={(event) => { setClearApiKey(event.target.checked); if (event.target.checked) setApiKey(""); }} />Remove the saved API key</label> : null}
        <div className="desktop-security-note"><ShieldCheck size={16} /><span>The key is encrypted by your operating system and cannot be read back by this page.</span></div>
        {error === undefined ? null : <p className="desktop-settings-error" role="alert">{error}</p>}
        {message === undefined ? null : <p className="desktop-settings-success" role="status"><CheckCircle2 size={15} />{message}</p>}
        <footer><button type="button" className="secondary" disabled={busy} onClick={testConnection}>{status === "testing" ? <LoaderCircle size={15} className="spin" /> : <PlugZap size={15} />}Test connection</button><button type="submit" disabled={busy || settings.model.trim() === ""}>{status === "saving" ? <LoaderCircle size={15} className="spin" /> : null}Save settings</button></footer>
      </form>
    </section>
  </div>;
}

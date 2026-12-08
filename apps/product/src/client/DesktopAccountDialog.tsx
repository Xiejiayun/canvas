import { useEffect, useRef, useState } from "react";
import { CheckCircle2, ExternalLink, LoaderCircle, LogOut, ShieldCheck, UserRound, X } from "lucide-react";

import type { DesktopAccountState } from "./desktop-runtime";

export function DesktopAccountDialog({ open, onClose, onState }: { open: boolean; onClose(): void; onState(state: DesktopAccountState): void }) {
  const [state, setState] = useState<DesktopAccountState>({ googleClientId: "" });
  const [clientId, setClientId] = useState("");
  const [status, setStatus] = useState<"loading" | "idle" | "saving" | "signing-in" | "disconnecting">("loading");
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  const apply = (value: DesktopAccountState) => {
    setState(value);
    setClientId(value.googleClientId);
    onState(value);
  };

  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    const previousFocus = document.activeElement;
    if (dialog !== null && !dialog.open && typeof dialog.showModal === "function") dialog.showModal();
    closeButtonRef.current?.focus();
    return () => {
      if (dialog?.open && typeof dialog.close === "function") dialog.close();
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!open || window.canvasDesktop === undefined) return;
    let active = true;
    void window.canvasDesktop.accounts.getState().then((value) => {
      if (!active) return;
      apply(value);
      setStatus("idle");
    }, (reason: unknown) => {
      if (!active) return;
      setError(reason instanceof Error ? reason.message : "Account settings could not be loaded.");
      setStatus("idle");
    });
    return () => { active = false; };
  // `onState` is intentionally sampled when the modal opens; callers pass a state setter.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;
  const desktop = typeof window === "undefined" ? undefined : window.canvasDesktop;
  const saveClientId = async () => {
    if (desktop === undefined) throw new Error("Desktop account service is unavailable.");
    const next = await desktop.accounts.saveGoogleClientId(clientId);
    apply(next);
    return next;
  };
  const signIn = () => {
    if (desktop === undefined) return;
    setStatus("signing-in");
    setError(undefined);
    setMessage("Complete sign-in in your browser…");
    void (async () => {
      if (clientId.trim() !== state.googleClientId) await saveClientId();
      const next = await desktop.accounts.signInWithGoogle();
      apply(next);
      setMessage("Google account connected. Local sessions remain available offline.");
    })().catch((reason: unknown) => {
      setMessage(undefined);
      setError(reason instanceof Error ? reason.message : "Google sign-in failed.");
    }).finally(() => setStatus("idle"));
  };
  const persistClientId = () => {
    setStatus("saving");
    setError(undefined);
    setMessage(undefined);
    void saveClientId().then(() => setMessage("Google OAuth client saved."), (reason: unknown) => setError(reason instanceof Error ? reason.message : "Google OAuth client could not be saved.")).finally(() => setStatus("idle"));
  };
  const disconnect = () => {
    if (desktop === undefined) return;
    setStatus("disconnecting");
    setError(undefined);
    void desktop.accounts.disconnect().then((next) => {
      apply(next);
      setMessage("Google account disconnected. Local sessions were not deleted.");
    }, (reason: unknown) => setError(reason instanceof Error ? reason.message : "Google account could not be disconnected.")).finally(() => setStatus("idle"));
  };
  const busy = status !== "idle";

  return <dialog ref={dialogRef} className="desktop-settings-backdrop model-connection-web-backdrop" aria-labelledby="desktop-account-title" onCancel={(event) => { event.preventDefault(); onClose(); }} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="desktop-settings-dialog desktop-account-dialog">
      <header><div><span><UserRound size={18} /></span><div><h2 id="desktop-account-title">Canvas account</h2><p>Connect Google now; add cloud sync when your server is ready.</p></div></div><button ref={closeButtonRef} type="button" onClick={onClose} aria-label="Close account settings"><X size={17} /></button></header>
      <div className="desktop-account-content">
        {status === "loading" ? <p className="model-connection-loading" role="status"><LoaderCircle size={15} className="spin" aria-hidden="true" /><span>Loading account settings…</span></p> : null}
        {state.account === undefined ? <>
          <div className="desktop-account-intro"><strong>Keep one stable identity</strong><p>Sign-in opens in your system browser. Canvas continues to save sessions locally and never embeds a Google client secret.</p></div>
          <label><span>Google OAuth Desktop client ID</span><input disabled={busy} value={clientId} onChange={(event) => setClientId(event.target.value)} placeholder="…apps.googleusercontent.com" /><small>Create an OAuth client with application type <strong>Desktop app</strong> in Google Cloud Console.</small></label>
          <div className="desktop-security-note"><ShieldCheck size={16} /><span>Authorization Code + PKCE · random loopback callback · no client secret</span></div>
        </> : <div className="desktop-connected-account"><span>{state.account.displayName.slice(0, 1).toUpperCase()}</span><div><small>Connected Google account</small><strong>{state.account.displayName}</strong><p>{state.account.email}</p></div><CheckCircle2 size={19} /></div>}
        {error === undefined ? null : <p className="desktop-settings-error" role="alert">{error}</p>}
        {message === undefined ? null : <p className="desktop-settings-success" role="status">{status === "signing-in" ? <LoaderCircle size={15} className="spin" /> : <CheckCircle2 size={15} />}{message}</p>}
        <footer>{state.account === undefined ? <><button type="button" className="secondary" disabled={busy || clientId.trim() === ""} onClick={persistClientId}>Save client ID</button><button type="button" disabled={busy || clientId.trim() === ""} onClick={signIn}>{status === "signing-in" ? <LoaderCircle size={15} className="spin" /> : <ExternalLink size={15} />}Continue with Google</button></> : <button type="button" className="secondary" disabled={busy} onClick={disconnect}>{status === "disconnecting" ? <LoaderCircle size={15} className="spin" /> : <LogOut size={15} />}Disconnect Google</button>}</footer>
      </div>
    </section>
  </dialog>;
}

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { LoaderCircle, Trash2 } from "lucide-react";
import type { HomeSession } from "./home-library";

export function CanvasDeleteDialog({ session, onDelete, onClose, onDeleted }: {
  session: HomeSession;
  onDelete(sessionId: string): Promise<void>;
  onClose(): void;
  onDeleted(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const id = useId();

  useEffect(() => {
    const element = dialog.current;
    const previousFocus = document.activeElement;
    if (element !== null && !element.open && typeof element.showModal === "function") element.showModal();
    cancel.current?.focus();
    return () => {
      if (element?.open && typeof element.close === "function") element.close();
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, []);

  useEffect(() => {
    if (busy) dialog.current?.focus({ preventScroll: true });
    else if (error !== undefined) cancel.current?.focus();
  }, [busy, error]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    void onDelete(session.sessionId).then(onDeleted, (reason: unknown) => {
      pending.current = false;
      setBusy(false);
      setError(reason instanceof Error ? reason.message : "删除失败，请重试。");
    });
  };

  return <dialog ref={dialog} className="canvas-delete-dialog" aria-labelledby={`${id}-title`} aria-describedby={`${id}-description`} onCancel={event => { event.preventDefault(); if (!pending.current) onClose(); }} onMouseDown={event => { if (event.target === event.currentTarget && !pending.current) onClose(); }}>
    <form onSubmit={submit}>
      <span className="canvas-delete-icon"><Trash2 size={22} aria-hidden="true" /></span>
      <h2 id={`${id}-title`}>删除这个画布？</h2>
      <p className="canvas-delete-name" title={session.title}>{session.title}</p>
      <p id={`${id}-description`}>删除后，画布及其中的作品将从工作空间移除。</p>
      {error === undefined ? null : <p className="canvas-delete-error" role="alert">{error}</p>}
      <footer>
        <button ref={cancel} type="button" disabled={busy} onClick={onClose}>取消</button>
        <button type="submit" className="canvas-delete-confirm" disabled={busy} aria-busy={busy}>{busy ? <LoaderCircle size={16} className="home-spinner" aria-hidden="true" /> : null}删除画布</button>
      </footer>
    </form>
  </dialog>;
}

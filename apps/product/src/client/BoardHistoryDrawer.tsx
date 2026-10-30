import { History, LoaderCircle, Redo2, RefreshCw, Undo2, X } from "lucide-react";
import { boardHistoryLabel, boardHistoryUnavailableMessage, type BoardHistoryEntry, type BoardHistoryPage } from "./board-history";
import "./resource-library.css";

export function BoardHistoryDrawer({ page, message, busy, readOnly, onAction, onReload, onMore, onClose }: {
  page?: BoardHistoryPage; message?: string; busy: boolean; readOnly: boolean;
  onAction(entry: BoardHistoryEntry): void; onReload(): void; onMore(): void; onClose(): void;
}) {
  return <aside className="artifact-history-drawer board-history-drawer" aria-label="Canvas history">
    <header><div><span><History size={16} /></span><div><strong>Canvas history</strong><small>Your accepted changes on this canvas</small></div></div><button type="button" onClick={onClose} aria-label="Close canvas history"><X size={16} /></button></header>
    <p className="board-history-description">Undo and redo restore placements and their pinned revisions. Resource versions remain in the project.</p>
    <section className="board-history-list">
      {page === undefined ? <p>{message === undefined ? "Loading canvas history…" : "History is unavailable."}</p> : page.entries.length === 0 ? <p>No accepted changes yet.</p> : page.entries.map((entry) => <article key={entry.originalTransactionId}><div><strong>{boardHistoryLabel(entry)}</strong><small>{new Date(entry.acceptedAt).toLocaleString()}</small></div><button type="button" disabled={busy || readOnly || !entry.available} title={boardHistoryUnavailableMessage(entry)} onClick={() => onAction(entry)}>{entry.nextAction === "undo" ? <Undo2 size={14} /> : <Redo2 size={14} />}{entry.nextAction === "undo" ? "Undo" : "Redo"}</button>{entry.available ? null : <p>{boardHistoryUnavailableMessage(entry)}</p>}</article>)}
      {page?.nextBeforeSequence == null ? null : <button type="button" disabled={busy} onClick={onMore}>Load earlier changes</button>}
    </section>
    <footer><button type="button" disabled={busy} onClick={onReload}><RefreshCw size={14} />Refresh</button>{busy ? <span><LoaderCircle size={14} /> Applying change…</span> : null}{message === undefined ? null : <p role="status">{message}</p>}</footer>
  </aside>;
}

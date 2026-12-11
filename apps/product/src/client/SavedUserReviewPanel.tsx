import { useEffect, useMemo, useRef, useState } from "react";
import "./saved-user-review.css";
import type { SavedUserReviewDecision, SavedUserReviewPort, SavedUserReviewRequest, SavedUserReviewState } from "@societas/editable-artifact-contracts";

interface Props {
  sourceDescription?: string;
  artifactId: string; revisionId: string; port: SavedUserReviewPort; local: boolean;
  disabled: boolean; dirty: boolean; readOnly: boolean;
  withSavedVersion(operation: () => Promise<void>): Promise<void>;
}
/** The host keys this panel by saved revision and fences its editor before a decision. */
export function SavedUserReviewPanel(props: Props) {
  const [loaded, setLoaded] = useState<{ source: object; value?: SavedUserReviewState; error?: string }>();
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [reload, setReload] = useState(0);
  const source = useMemo(() => ({ port: props.port, artifactId: props.artifactId, revisionId: props.revisionId, reload }), [props.port, props.artifactId, props.revisionId, reload]);
  const loading = loaded?.source !== source, state = loading ? undefined : loaded?.value;
  const active = useRef(true), inFlight = useRef(false);
  const attempt = useRef<{ key: string; request: SavedUserReviewRequest } | undefined>(undefined);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => {
    let cancelled = false;
    void props.port.get(props.artifactId, props.revisionId).then(value => {
      if (!cancelled) { setLoaded({ source, value }); setError(""); setUnconfirmed(false); attempt.current = undefined; }
    }, reason => { if (!cancelled) setLoaded({ source, error: reason instanceof Error ? reason.message : String(reason) }); });
    return () => { cancelled = true; };
  }, [props.port, props.artifactId, props.revisionId, source]);
  const latest = state?.latest, label = latest?.decision === "ready" ? "可用" : latest?.decision === "needs_changes" ? "需要修改" : latest?.decision === "withdrawn" ? "已撤回" : "待验收";
  const submit = async (decision: SavedUserReviewDecision) => {
    if (inFlight.current || loading || !state || props.disabled || props.dirty || props.readOnly) return;
    if (decision === "needs_changes" && !note.trim()) { setError("请说明需要修改的内容。"); return; }
    const fields = { artifactId: props.artifactId, revisionId: props.revisionId, sourceContentHash: state.sourceContentHash, expectedReviewId: latest?.reviewId ?? null, decision, note };
    const key = JSON.stringify(fields);
    if (attempt.current?.key !== key) attempt.current = { key, request: { schemaVersion: 1, mutationId: crypto.randomUUID(), ...fields } };
    const request = attempt.current.request;
    let submitted = false;
    inFlight.current = true; setPending(true); setError("");
    try {
      await props.withSavedVersion(async () => {
        submitted = true;
        await props.port.submit(request);
        // An exact retry may return an older decision; always display the current personal state.
        const current = await props.port.get(props.artifactId, props.revisionId);
        if (active.current) { setLoaded({ source, value: current }); setNote(""); setUnconfirmed(false); attempt.current = undefined; }
      });
    } catch (reason) {
      if (active.current) {
        if (submitted) setUnconfirmed(true);
        setError(`${reason instanceof Error ? reason.message : String(reason)} 若提交结果尚未确认，可保持原内容重试；重新读取会获取当前决定。`);
      }
    } finally { inFlight.current = false; if (active.current) setPending(false); }
  };
  const disabled = props.disabled || props.dirty || props.readOnly || loading || pending || !state;
  return <details className="native-user-review" data-review-revision={props.revisionId}>
    <summary>我的验收 · {loading ? "正在读取…" : pending ? "正在记录…" : unconfirmed ? "尚未确认" : state ? label : "暂不可用"}{props.local ? " · 仅本机" : ""}</summary>
    <div className="native-user-review__body">
      <p>{props.sourceDescription ?? "此决定仅适用于当前已保存版本。新版本需重新验收。"}</p>
      {props.local && <p>本机记录不与云端同步；切换账号会切换本机验收身份。</p>}
      {latest && <p role="status">{pending || unconfirmed ? "上次读取：" : ""}{label} · {latest.actorDisplayName} · {new Date(latest.createdAt).toLocaleString()}{latest.note ? ` · ${latest.note}` : ""}</p>}
      {props.dirty ? <p>请先保存当前修改，再验收这一版本。</p> : props.readOnly ? <p>需要项目编辑权限才能记录验收。</p> : null}
      <label>验收备注<textarea aria-label="验收备注" value={note} maxLength={2000} disabled={props.disabled || props.readOnly || pending} placeholder="选择“需要修改”时，请说明修改内容" onChange={event => setNote(event.target.value)} /></label>
      <div className="native-user-review__actions">
        <button type="button" className="native-user-review__approve" disabled={disabled} onClick={() => void submit("ready")}>{pending ? "正在记录…" : "标记可用"}</button>
        <button type="button" disabled={disabled || !note.trim()} onClick={() => void submit("needs_changes")}>需要修改</button>
        {latest && latest.decision !== "withdrawn" && <button type="button" disabled={disabled} onClick={() => void submit("withdrawn")}>撤回我的验收</button>}
        <button type="button" disabled={loading || pending || props.disabled} onClick={() => { setError(""); setReload(value => value + 1); }}>重新读取验收</button>
      </div>
      {!loading && (error || loaded?.error) && <p role="alert">{error || loaded?.error}</p>}
      <small>记录个人判断；模型检查与团队发布权限保持独立。</small>
    </div>
  </details>;
}

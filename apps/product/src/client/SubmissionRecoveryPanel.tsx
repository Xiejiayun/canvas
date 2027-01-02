import { localizeSubmissionErrorMessage } from "./submission-error-locale";
import type { SubmissionRecoveryRecord } from "./submission-recovery-store";
import "./submission-recovery.css";

export interface SubmissionRecoveryPanelProps {
  records: SubmissionRecoveryRecord[];
  runningIds: string[];
  waitingIds: string[];
  disabled?: boolean;
  message?: string;
  onRetry(record: SubmissionRecoveryRecord): void;
  onDismiss?(record: SubmissionRecoveryRecord): void;
  onRefresh(): void;
  onCreateWithUnreadableRecords?: () => void;
  createDisabled?: boolean;
}

function submissionStatus(record: SubmissionRecoveryRecord, running: boolean, waiting: boolean) {
  const { entry, checkpoint } = record;
  if (running) {
    if (entry === "agent") return "正在读取原任务进度。";
    return waiting ? "原提交正在等待你的回答，请打开后继续。" : "正在处理原提交，可以打开查看进度。";
  }
  if (entry !== "home" && checkpoint.phase === "prepared") return "原请求已保存在本机，尚未发送。";
  if (entry === "agent") {
    return checkpoint.taskId === undefined ? "尚未确认任务接收结果，继续将使用原请求。" : "原任务已接收，打开将读取同一任务的进度与结果。";
  }
  if (checkpoint.phase === "completed") return "原结果已经保存，可以重新打开画布。";
  if (entry === "generation") {
    return checkpoint.generationId === undefined ? "尚未确认生成接收结果，继续将先查找原生成，再使用原请求。" : "原生成已接收，打开后可查看保存的进度、结果或恢复选项。";
  }
  return checkpoint.canvasId === undefined ? "尚未确认创建结果，重试将继续原来的创建请求。" : "原画布已创建，继续确认这次生成的结果。";
}

export function SubmissionRecoveryPanel({ records, runningIds, waitingIds, disabled, message, onRetry, onDismiss, onRefresh, onCreateWithUnreadableRecords, createDisabled }: SubmissionRecoveryPanelProps) {
  if (records.length === 0 && message === undefined) return null;
  return <section className="submission-recovery" aria-label="保留的提交">
    <header><strong>继续之前的提交</strong><span>原输入保留在此浏览器</span></header>
    {message === undefined ? null : <p role="alert">{localizeSubmissionErrorMessage(message)} <button type="button" onClick={onRefresh}>重试读取</button></p>}
    {onCreateWithUnreadableRecords === undefined ? null : <details>
      <summary>旧记录无法读取时继续创建</summary>
      <p>无法确认旧提交是否已执行。提交当前输入可能产生重复画布。所有旧记录仍保留，可以稍后重试读取。</p>
      <button type="button" disabled={disabled || createDisabled} onClick={onCreateWithUnreadableRecords}>保留旧记录并继续创建</button>
    </details>}
    {records.map(record => {
      const running = runningIds.includes(record.id);
      const agent = record.entry === "agent";
      const generation = record.entry === "generation";
      const original = generation && typeof record.request.generation === "object" && record.request.generation !== null ? record.request.generation as Record<string, unknown> : undefined;
      const selection = original?.currentPrototype !== null && typeof original?.currentPrototype === "object" ? original.currentPrototype as Record<string, unknown> : undefined;
      const agentInput = agent && typeof record.request.input === "object" && record.request.input !== null ? record.request.input as Record<string, unknown> : undefined;
      const agentIntent = typeof agentInput?.structuredIntent === "object" && agentInput.structuredIntent !== null ? agentInput.structuredIntent as Record<string, unknown> : undefined;
      const agentScope = agentIntent?.scope === "prototype" ? "作品" : agentIntent?.scope === "document" ? "整个文档" : agentIntent?.scope === "page" ? "页面" : agentIntent?.scope === "selection" ? "所选对象" : "画布布局";
      const target = agent ? record.draft.target : undefined;
      return <article key={record.id} aria-label={`保留的提交：${record.draft.prompt}`}>
        <p className="submission-recovery-prompt">{record.draft.prompt}</p>
        {target === undefined ? null : <p aria-label="原任务目标">原目标：{target.label} · 原范围：{agentScope}{target.pageId === undefined ? "" : ` · 页面：${target.pageLabel ?? target.pageId}`}{target.artifactRevisionId === undefined ? "" : ` · 原版本：${target.artifactRevisionId}`}</p>}
        {original === undefined ? null : <p>{original.scope === "generate-here" ? "原范围：在此处新建" : "原范围：在画布中新建"}{typeof selection?.title === "string" ? ` · 提交时选中：${selection.title}` : ""}</p>}
        {record.draft.artifactReferences.length === 0 ? null : <ul aria-label="原提交的作品引用">{record.draft.artifactReferences.map((reference, index) => <li key={index}>{String(reference["label"] ?? "作品引用")} · {String(reference["artifactRevisionId"] ?? "原版本")}</li>)}</ul>}
        {record.draft.images.length === 0 ? null : <ul className="submission-recovery-images">{record.draft.images.map(image => <li key={image.revisionId}><img src={`data:${image.mediaType};base64,${image.base64}`} alt={image.name} /><span>{image.name}</span></li>)}</ul>}
        <p role="status">{submissionStatus(record, running, waitingIds.includes(record.id))}</p>
        {record.checkpoint.message === undefined || agent && running ? null : <p className="submission-recovery-error" role={agent ? "alert" : undefined}>{localizeSubmissionErrorMessage(record.checkpoint.message)}</p>}
        <div className="submission-recovery-actions">
          <button type="button" disabled={disabled || agent && running} onClick={() => onRetry(record)}>{agent && record.checkpoint.taskId !== undefined ? "查看原任务" : running ? "查看原提交" : record.checkpoint.phase === "completed" ? "打开原结果" : generation && record.checkpoint.generationId !== undefined ? "查看原生成" : "继续原提交"}</button>
          {onDismiss === undefined ? null : <button type="button" disabled={disabled || running} onClick={() => onDismiss(record)}>放弃此记录</button>}
        </div>
      </article>;
    })}
  </section>;
}

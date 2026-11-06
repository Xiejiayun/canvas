import type { DesktopGenerationRecord } from "../../../desktop/src/shared/generation-recovery";
import "./submission-recovery.css";

const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
export function DesktopSubmissionRecoveryPanel({ records, unreadable, message, busyId, onContinue, onRefresh, onNewAttempt }: {
  records: DesktopGenerationRecord[]; unreadable: number; message?: string; busyId?: string;
  onContinue(record: DesktopGenerationRecord, resolution?: "copy"): void;
  onRefresh(): void;
  onNewAttempt(record: DesktopGenerationRecord): void;
}) {
  if (records.length === 0 && unreadable === 0 && message === undefined) return null;
  return <section className="submission-recovery" aria-label="本机保留的提交">
    <header><strong>继续之前的提交</strong><span>原输入和结果保留在本机</span></header>
    {message === undefined ? null : <p role="alert">{message}</p>}
    {unreadable === 0 ? null : <p role="alert">有 {unreadable} 条原记录暂时无法读取。记录没有删除，也没有重新调用模型。</p>}
    <button type="button" onClick={onRefresh}>刷新本机记录</button>
    {records.map(record => {
      const presentation = object(record.input["presentation"]), request = object(presentation["request"]), generation = object(record.input["generation"]);
      const target = object(request["currentPrototype"]), binding = object(record.input["model"]), model = object(binding["connection"]);
      const images = Array.isArray(request["referenceImages"]) ? request["referenceImages"].map(object) : [];
      const references = Array.isArray(request["artifactReferences"]) ? request["artifactReferences"].map(object) : [];
      const prompt = String(request["intent"] ?? request["prompt"] ?? generation["intent"] ?? "原提交");
      return <article key={`${record.scope.sessionId}:${record.id}`} aria-label={`本机提交：${prompt}`}>
        <p className="submission-recovery-prompt">{prompt}</p>
        <p>原范围：{generation["artifactEdit"] === undefined ? "新建作品" : request["scope"] === "selection" ? "所选对象" : request["scope"] === "page" ? "页面" : "作品"}{typeof target["title"] === "string" ? ` · ${target["title"]}` : ""}{typeof target["artifactRevisionId"] === "string" ? ` · ${target["artifactRevisionId"]}` : ""}</p>
        {typeof model["model"] === "string" ? <p>原模型：{model["model"]}</p> : null}
        {references.length === 0 ? null : <ul aria-label="原提交的作品引用">{references.map((reference, index) => <li key={index}>{String(reference["label"] ?? "作品引用")} · {String(reference["artifactRevisionId"] ?? "原版本")}</li>)}</ul>}
        {images.length === 0 ? null : <ul className="submission-recovery-images">{images.map((image, index) => <li key={index}>{["image/png", "image/jpeg", "image/webp"].includes(String(image["mediaType"])) && typeof image["base64"] === "string" ? <img src={`data:${image["mediaType"]};base64,${image["base64"]}`} alt={String(image["name"] ?? "参考图片")} /> : null}<span>{String(image["name"] ?? "参考图片")}</span></li>)}</ul>}
        <p role="status">{record.state === "prepared" ? "原请求已保留，尚未开始生成。继续将使用原请求和原模型。" : record.state === "completed" ? "原结果已保存在本机。找回时不会调用模型。" : "原请求已开始执行，尚无已保存的结果。检查不会再次调用模型。"}</p>
        <button type="button" disabled={busyId !== undefined} onClick={() => onContinue(record)}>{busyId === record.id ? "正在处理原提交…" : record.state === "prepared" ? "继续原提交" : record.state === "completed" ? "找回原结果" : "检查原结果"}</button>
        {record.state === "completed" && generation["artifactEdit"] !== undefined ? <button type="button" disabled={busyId !== undefined} onClick={() => onContinue(record, "copy")}>另存为独立副本</button> : null}
        {record.state === "completed" ? null : <details><summary>重新生成一个独立请求</summary><p>原请求可能仍在执行。新请求使用当前模型，可能产生重复结果或费用。原请求与原结果仍会保留。</p><button type="button" disabled={busyId !== undefined} onClick={() => onNewAttempt(record)}>保留原请求并重新生成</button></details>}
      </article>;
    })}
  </section>;
}

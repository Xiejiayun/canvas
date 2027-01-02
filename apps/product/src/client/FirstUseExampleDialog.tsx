import { useEffect, useId, useRef, useState } from "react";
import { ArrowRight, Download, X } from "lucide-react";
import { renderHtmlPrototypeHtml } from "@societas/prototype-artifacts";
import { HtmlAppFrame } from "./HtmlAppFrame";
import { downloadGeneratedSourceFile } from "./GeneratedSourceFiles";
import { firstUseExample } from "./first-use-example";
import "./first-use-example.css";

export function FirstUseExampleDialog({ onClose, onReturn }: { onClose(): void; onReturn?(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [downloadError, setDownloadError] = useState<string>();
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    closeButton.current?.focus();
    return () => element?.close();
  }, []);
  const download = () => {
    setDownloadError(undefined);
    try { downloadGeneratedSourceFile({ path: "canvas-running-example.html", content: renderHtmlPrototypeHtml(firstUseExample) }); }
    catch { setDownloadError("示例暂时无法下载，请重新打开示例后再试。"); }
  };
  return <dialog ref={dialog} className="first-use-dialog" aria-labelledby={`${id}-title`} aria-describedby={`${id}-description`} onCancel={event => { event.preventDefault(); onClose(); }} onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <header className="first-use-header"><div><span className="first-use-label">交互原型示例</span><h2 id={`${id}-title`}>先体验一个可以操作的想法</h2></div><button ref={closeButton} type="button" className="first-use-close" aria-label="关闭交互示例" onClick={onClose}><X size={20} aria-hidden="true" /></button></header>
    <div className="first-use-body">
      <section className="first-use-intro" aria-label="示例介绍">
        <h3>小步 · 跑步 App</h3>
        <p id={`${id}-description`}>这是预先制作的交互示例，无需连接模型。数据为虚构，不记录真实运动。</p>
      </section>
      <div className="first-use-preview"><HtmlAppFrame document={firstUseExample} title="小步跑步 App 交互示例" onEscape={onClose} /></div>
      <section className="first-use-guide" aria-label="示例操作与下载">
        <ol><li><strong>调整每周目标</strong><span>在计划页改变距离，再回到首页查看进度变化。</span></li><li><strong>体验开始与结束</strong><span>点击跑步按钮，看看界面如何回应你的操作。</span></li></ol>
        <p className="first-use-boundary">示例使用虚构数据，只演示前端交互，没有账号、定位或运动记录服务。关闭后会重置本次体验。</p>
        <button type="button" className="first-use-download" onClick={download}><Download size={16} aria-hidden="true" />下载交互示例 HTML</button>
        <p className="first-use-download-note">可在浏览器中离线打开；下载的是原始示例。</p>
        {downloadError === undefined ? null : <p className="first-use-error" role="alert">{downloadError}</p>}
      </section>
    </div>
    <footer className="first-use-footer">{onReturn ? <span>你的需求和参考图仍保留在首页。</span> : null}<button type="button" onClick={onReturn ?? onClose}>{onReturn ? "回到我的想法" : "返回首页"}<ArrowRight size={16} aria-hidden="true" /></button></footer>
  </dialog>;
}

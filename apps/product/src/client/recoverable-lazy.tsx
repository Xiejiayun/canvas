/* eslint-disable react-refresh/only-export-components -- this factory creates module-scoped loadable components */
import { useEffect, useId, useRef, useState, type ComponentType } from "react";
import "./module-load.css";

interface LoadOptions<Props> {
  title: string;
  modal?: boolean;
  dismissLabel?: string;
  onDismiss?(props: Props): void;
}

type Loaded<Props> = { default: ComponentType<Props> };
type LoadState<Props> = { status: "loading" | "error" } | { status: "ready"; module: Loaded<Props> };

/** Keep import failures inside the requested surface, leaving its parent's
 * session/draft state mounted. Browsers cache failed module requests for the
 * document's lifetime, so recovery needs a user-initiated page reload. */
export function recoverableLazy<Props extends object>(load: () => Promise<Loaded<Props>>, options: LoadOptions<Props>): ComponentType<Props> {
  let loaded: Loaded<Props> | undefined;
  let failed = false;
  let pending: Promise<Loaded<Props>> | undefined;
  const loadModule = () => {
    if (loaded !== undefined) return Promise.resolve(loaded);
    pending ??= Promise.resolve().then(load).then(module => {
      if (module.default === undefined) throw new Error("The requested Canvas module has no component export.");
      loaded = module;
      return module;
    }).catch((error: unknown) => {
      failed = true;
      // Retain diagnostics without exposing raw URLs or error details in the UI.
      console.error(`Canvas could not load ${options.title}.`, error);
      throw error;
    }).finally(() => { pending = undefined; });
    return pending;
  };
  return function RecoverableModule(props: Props) {
    const [state, setState] = useState<LoadState<Props>>(() => loaded === undefined ? { status: failed ? "error" : "loading" } : { status: "ready", module: loaded });
    useEffect(() => {
      if (failed) { setState({ status: "error" }); return; }
      let active = true;
      void loadModule().then(module => { if (active) setState({ status: "ready", module }); }, () => { if (active) setState({ status: "error" }); });
      return () => { active = false; };
    }, []);
    if (state.status === "ready") {
      const Component = state.module.default;
      return <Component {...props} />;
    }
    return <ModuleLoadNotice title={options.title} failed={state.status === "error"} modal={options.modal}
      dismissLabel={options.dismissLabel} onDismiss={options.onDismiss === undefined ? undefined : () => options.onDismiss?.(props)} />;
  };
}

function ModuleLoadNotice({ title, failed, modal, dismissLabel = "关闭", onDismiss }: {
  title: string;
  failed: boolean;
  modal?: boolean;
  dismissLabel?: string;
  onDismiss?(): void;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (modal && element && !element.open) element.showModal();
    return () => element?.close();
  }, [modal]);
  const content = <div className="module-load-notice">
    <div role={failed ? "alert" : "status"}>
      <h2 id={titleId}>{failed ? `${title}暂时无法加载` : `正在加载${title}…`}</h2>
      {failed && <p>请检查网络连接，恢复后重新加载页面。当前会话仍保留在本页。</p>}
    </div>
    <div className="module-load-actions">
      {onDismiss && <button type="button" onClick={onDismiss}>{dismissLabel}</button>}
      {failed && <button type="button" className="module-load-primary" onClick={() => window.location.reload()}>重新加载页面</button>}
    </div>
    {failed && <p className="module-load-footnote">重新加载会刷新整个页面，尚未保存的修改可能丢失。{onDismiss ? `可先${dismissLabel}，保留当前内容。` : "请确认重要内容已保存后再刷新。"}</p>}
  </div>;
  return modal
    ? <dialog className="module-load-dialog" ref={dialog} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); onDismiss?.(); }}>{content}</dialog>
    : <section className="module-load-panel" aria-labelledby={titleId}>{content}</section>;
}

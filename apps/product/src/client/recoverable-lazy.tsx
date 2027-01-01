/* eslint-disable react-refresh/only-export-components -- this factory creates module-scoped loadable components */
import { useCallback, useEffect, useId, useRef, useState, type ComponentType } from "react";
import "./module-load.css";

interface LoadOptions<Props> {
  title: string;
  modal?: boolean;
  dismissLabel?: string;
  onDismiss?(props: Props): void;
}

type Loaded<Props> = { default: ComponentType<Props> };
type LoadState<Props> = { status: "loading" | "error"; retry?: boolean } | { status: "ready"; module: Loaded<Props> };

async function retryPreload(link: HTMLLinkElement, attempt: number) {
  if (!link.isConnected) throw new Error("The failed resource is no longer available.");
  const replacement = link.cloneNode() as HTMLLinkElement;
  const script = link.rel === "modulepreload";
  if (script) {
    const url = new URL(link.href);
    url.searchParams.set("canvas-retry", String(attempt));
    replacement.href = url.href;
  }
  try {
    await new Promise<void>((resolve, reject) => {
      replacement.onload = () => resolve();
      replacement.onerror = () => reject(new Error("The requested Canvas resource failed to load."));
      link.before(replacement);
    });
    if (script) {
      // Leave Vite's original link in place. The build hook reads only this
      // number and imports the freshly preloaded version of its own chunk.
      link.dataset.canvasRetry = String(attempt);
      replacement.remove();
    } else link.remove();
  } catch (error) {
    replacement.remove();
    throw error;
  } finally {
    replacement.onload = replacement.onerror = null;
  }
}

/** Vite creates its preload links synchronously and skips them on later imports.
 * Only a failed preload can opt into a fresh script URL. An exception thrown
 * while evaluating a downloaded module must not trigger another evaluation. */
function withPreloadRetry<Module>(load: () => Promise<Module>) {
  const failed = new Set<HTMLLinkElement>();
  let attempt = 0;
  return async () => {
    if (failed.size) attempt++;
    for (const link of failed) {
      await retryPreload(link, attempt);
      failed.delete(link);
    }
    const links = document.head.getElementsByTagName("link");
    const start = links.length;
    const request = load();
    // A stylesheet can reject the import while its script is still in flight.
    // Release each pair of listeners when that link settles.
    for (let index = start; index < links.length; index++) {
      const link = links.item(index);
      if (link?.rel !== "stylesheet" && link?.rel !== "modulepreload") continue;
      const settle = (event: Event) => {
        if (event.type === "error") failed.add(link);
        link.removeEventListener("error", settle, true);
        link.removeEventListener("load", settle, true);
      };
      link.addEventListener("error", settle, true);
      link.addEventListener("load", settle, true);
    }
    return request;
  };
}

/** Keep import failures inside the requested surface, leaving its parent's
 * session/draft state mounted. Reopening stays in the failure notice without
 * triggering unprompted reloads, while explicit Retry clears the failed latch
 * so transient chunk errors can recover without reloading the page. */
export function recoverableLazy<Props extends object>(load: () => Promise<Loaded<Props>>, options: LoadOptions<Props>): ComponentType<Props> {
  const importModule = withPreloadRetry(load);
  let loaded: Loaded<Props> | undefined;
  let failed = false;
  let pending: Promise<Loaded<Props>> | undefined;
  const loadModule = () => {
    if (loaded !== undefined) return Promise.resolve(loaded);
    pending ??= Promise.resolve().then(importModule).then(module => {
      if (module.default === undefined) throw new Error("The requested Canvas module has no component export.");
      loaded = module;
      failed = false;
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
    const mounted = useRef(true);
    useEffect(() => {
      mounted.current = true;
      return () => { mounted.current = false; };
    }, []);
    const attemptLoad = useCallback((forceRetry: boolean) => {
      if (forceRetry) {
        failed = false;
        setState({ status: "loading", retry: true });
      } else if (failed) {
        setState({ status: "error" });
        return;
      }
      void loadModule().then(
        (module) => { if (mounted.current) setState({ status: "ready", module }); },
        () => { if (mounted.current) setState({ status: "error", retry: forceRetry }); },
      );
    }, []);
    useEffect(() => {
      if (loaded !== undefined) {
        setState({ status: "ready", module: loaded });
        return;
      }
      attemptLoad(false);
    }, [attemptLoad]);
    if (state.status === "ready") {
      const Component = state.module.default;
      return <Component {...props} />;
    }
    return <ModuleLoadNotice
      title={options.title}
      failed={state.status === "error"}
      retry={state.retry}
      modal={options.modal}
      dismissLabel={options.dismissLabel}
      onRetry={() => attemptLoad(true)}
      onDismiss={options.onDismiss === undefined ? undefined : () => options.onDismiss?.(props)}
    />;
  };
}

function ModuleLoadNotice({ title, failed, retry = false, modal, dismissLabel = "关闭", onRetry, onDismiss }: {
  title: string;
  failed: boolean;
  retry?: boolean;
  modal?: boolean;
  dismissLabel?: string;
  onRetry?(): void;
  onDismiss?(): void;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const retrying = retry && !failed;
  useEffect(() => {
    const element = dialog.current;
    if (modal && element && !element.open && typeof element.showModal === "function") element.showModal();
    return () => { if (element?.open && typeof element.close === "function") element.close(); };
  }, [modal]);
  const content = <div className="module-load-notice">
    <div role={failed ? "alert" : "status"}>
      <h2 id={titleId}>{failed ? `${title}暂时无法加载` : `正在加载${title}…`}</h2>
      {failed && <p>{retry ? "重试仍未成功。请检查网络连接。如果问题持续，请先保存修改，再重新加载页面。" : "请检查网络连接，可尝试重试加载或重新加载页面。当前会话仍保留在本页。"}</p>}
    </div>
    <div className="module-load-actions">
      {onDismiss && <button type="button" onClick={onDismiss}>{dismissLabel}</button>}
      {(failed || retrying) && onRetry && <button type="button" aria-disabled={retrying} onClick={retrying ? undefined : onRetry}>{retrying ? "正在重试…" : "重试加载"}</button>}
      {failed && <button type="button" className="module-load-primary" onClick={() => window.location.reload()}>重新加载页面</button>}
    </div>
    {failed && <p className="module-load-footnote">重新加载会刷新整个页面，尚未保存的修改可能丢失。{onDismiss ? `可先${dismissLabel}，保留当前内容。` : "请确认重要内容已保存后再刷新。"}</p>}
  </div>;
  return modal
    ? <dialog className="module-load-dialog" ref={dialog} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); onDismiss?.(); }}>{content}</dialog>
    : <section className="module-load-panel" aria-labelledby={titleId}>{content}</section>;
}

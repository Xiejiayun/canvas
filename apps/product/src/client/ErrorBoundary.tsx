import { Component, type ErrorInfo, type ReactNode } from "react";
import "./module-load.css";

export interface ErrorBoundaryProps {
  title: string;
  children: ReactNode;
  compact?: boolean;
  dismissLabel?: string;
  onDismiss?(): void;
  onRetry?(): void;
}

interface ErrorBoundaryState {
  error: Error | undefined;
  retryCount: number;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: undefined, retryCount: 0 };

  static getDerivedStateFromError(error: unknown): Partial<ErrorBoundaryState> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`Canvas ${this.props.title} render error.`, error, info.componentStack);
  }

  private handleRetry = (): void => {
    this.setState((previous) => ({ error: undefined, retryCount: previous.retryCount + 1 }));
    this.props.onRetry?.();
  };

  override render(): ReactNode {
    if (this.state.error === undefined) {
      return this.state.retryCount === 0
        ? this.props.children
        : <div className="error-boundary-slot" key={this.state.retryCount}>{this.props.children}</div>;
    }
    const { title, compact = false, dismissLabel = "关闭", onDismiss } = this.props;
    return <section
      className={compact ? "module-load-panel module-load-panel--compact" : "module-load-panel"}
      role="alert"
      aria-live="assertive"
    >
      <div className="module-load-notice">
        <h2>{title}遇到渲染错误</h2>
        <p>该面板暂时无法正常显示。你可以重试渲染，或重新加载页面；当前未受影响的内容仍保留在本页。</p>
        <div className="module-load-actions">
          <button type="button" className="module-load-primary" onClick={this.handleRetry}>重试</button>
          {onDismiss && <button type="button" onClick={onDismiss}>{dismissLabel}</button>}
          <button type="button" onClick={() => window.location.reload()}>重新加载页面</button>
        </div>
        <p className="module-load-footnote">重新加载会刷新整个页面，尚未保存的修改可能丢失。</p>
      </div>
    </section>;
  }
}

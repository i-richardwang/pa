import { TriangleAlertIcon } from "lucide-react";
import * as React from "react";
import { getErrorMessage } from "#/lib/errors";
import { EmptyPanel } from "#/ui/kit/empty_panel";
import { Button } from "#/ui/primitives/button";

export type ErrorBoundaryFallbackProps = {
  error: Error;
  reset: () => void;
};

export type ErrorBoundaryProps = {
  children: React.ReactNode;
  title?: string;
  description?: string;
  retryLabel?: string;
  resetKey?: unknown;
  onError?: (error: Error, info: React.ErrorInfo) => void;
  onReset?: () => void;
  fallback?: React.ReactNode | ((props: ErrorBoundaryFallbackProps) => React.ReactNode);
};

type ErrorBoundaryState = {
  error: Error | null;
};

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      error: error instanceof Error ? error : new Error(String(error)),
    };
  }

  override componentDidCatch(error: Error, info: React.ErrorInfo): void {
    this.props.onError?.(error, info);
  }

  override componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.error !== null && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  private readonly reset = (): void => {
    this.setState({ error: null });
    this.props.onReset?.();
  };

  override render(): React.ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;

    if (typeof this.props.fallback === "function") {
      return this.props.fallback({ error, reset: this.reset });
    }
    if (this.props.fallback !== undefined) {
      return this.props.fallback;
    }

    const description =
      this.props.description ?? getErrorMessage(error, "发生意外错误，请重试或刷新页面。");

    return (
      <div className="flex min-h-0 flex-1 flex-col" data-slot="error-boundary" role="alert">
        <EmptyPanel
          action={
            <Button onClick={this.reset} variant="filled">
              {this.props.retryLabel ?? "重试"}
            </Button>
          }
          description={description}
          icon={<TriangleAlertIcon className="text-pa-danger-fg" />}
          text={this.props.title ?? "页面渲染出错"}
        />
      </div>
    );
  }
}

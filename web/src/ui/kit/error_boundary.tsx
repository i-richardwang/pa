import { Link } from "@tanstack/react-router";
import { FileQuestionIcon, TriangleAlertIcon } from "lucide-react";
import * as React from "react";
import { getErrorMessage } from "#/lib/errors";
import { EmptyPanel } from "#/ui/kit/empty_panel";
import { Button } from "#/ui/primitives/button";

/** A page that could not be shown. The way back loads afresh, which also clears what broke it. */
export function PageFailure({
  error,
  retry,
  title = "页面出错了",
  description,
  retryLabel = "重试",
}: {
  error: unknown;
  retry: () => void;
  title?: string;
  description?: string;
  retryLabel?: string;
}): React.ReactElement {
  return (
    <div className="flex min-h-[70svh] flex-1 flex-col" data-slot="error-boundary" role="alert">
      <EmptyPanel
        action={
          <div className="flex items-center gap-2">
            <Button onClick={retry} variant="primary">
              {retryLabel}
            </Button>
            <Button render={<a href="/boards" />} variant="tertiary">
              重新加载并前往看板
            </Button>
          </div>
        }
        description={
          description ?? getErrorMessage(error, "请先重试。如果仍然出错，前往看板或稍后再来。")
        }
        icon={<TriangleAlertIcon className="text-negative" />}
        text={title}
      />
    </div>
  );
}

/** Stands in for an address that names no page. */
export function PageNotFound(): React.ReactElement {
  return (
    <EmptyPanel
      action={
        <Button render={<Link to="/boards" />} variant="primary">
          前往看板
        </Button>
      }
      description="网址可能有误，或内容已被移走。"
      icon={<FileQuestionIcon />}
      text="找不到这个页面"
    />
  );
}

type ErrorBoundaryFallbackProps = {
  error: Error;
  reset: () => void;
};

type ErrorBoundaryProps = {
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

    return (
      <PageFailure
        description={this.props.description}
        error={error}
        retry={this.reset}
        retryLabel={this.props.retryLabel}
        title={this.props.title}
      />
    );
  }
}

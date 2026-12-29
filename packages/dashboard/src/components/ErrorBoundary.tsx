import { Component, type ReactNode, type ErrorInfo } from 'react';
import { Button } from './ui';

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorInfo: ErrorInfo | null;
}

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null, errorInfo: null };
  }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    this.setState({ errorInfo });
    console.error('[Hawkeye ErrorBoundary]', error.message, '\n', errorInfo.componentStack);
  }

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) return this.props.fallback;
      return (
        <div role="alert" className="card m-4 space-y-4 p-6">
          <div>
            <h2 className="text-lg font-semibold tracking-tight text-hawk-text">
              This page could not be drawn
            </h2>
            <p className="mt-1 text-sm text-hawk-text2">
              The protection does not depend on this page: it goes on.
            </p>
          </div>
          <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-xl bg-hawk-surface2 p-4 font-mono text-xs text-hawk-text">
            {this.state.error?.message}
          </pre>
          {this.state.errorInfo?.componentStack && (
            <details>
              <summary className="link cursor-pointer">Technical details</summary>
              <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-xs text-hawk-text2">
                {this.state.errorInfo.componentStack}
              </pre>
            </details>
          )}
          <Button
            look="primary"
            onClick={() => this.setState({ hasError: false, error: null, errorInfo: null })}
          >
            Try again
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}

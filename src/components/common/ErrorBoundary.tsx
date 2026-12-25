import { Component, ErrorInfo, ReactNode } from 'react';
import { reportError } from '../../utils/errorReporter';
import {
  claimChunkErrorForBoundary,
  hardReload,
  reportExhaustedChunkLoad,
} from '../../utils/lazyWithRetry';

export interface ErrorBoundaryFallbackProps {
  resetErrorBoundary: () => void;
}

interface Props {
  children: ReactNode;
  fallback?: ReactNode | ((props: ErrorBoundaryFallbackProps) => ReactNode);
  /**
   * When any entry changes (compared via `Object.is`), a tripped boundary
   * resets automatically so a transient crash on one route/table never bricks
   * sibling routes or multi-table navigation for the rest of the session.
   */
  resetKeys?: ReadonlyArray<unknown>;
  onReset?: () => void;
}

interface State {
  hasError: boolean;
  /** A stale chunk is being replaced by a cache-busted reload. */
  chunkRecovering: boolean;
}

class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = {
      hasError: false,
      chunkRecovering: false,
    };
  }

  static getDerivedStateFromError(_: Error): State {
    return { hasError: true, chunkRecovering: false };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    // Stale chunks after a deploy: one shared, build-keyed guarded hard
    // reload (utils/lazyWithRetry). A recovered chunk is not an error report.
    const chunk = claimChunkErrorForBoundary(error);
    if (chunk === 'recovering') {
      console.warn('[ErrorBoundary] Stale chunk detected, reloading...');
      this.setState({ chunkRecovering: true });
      return;
    }
    if (chunk === 'exhausted') {
      reportExhaustedChunkLoad(error, 'ErrorBoundary');
      return;
    }
    reportError(error, 'ErrorBoundary', { componentStack: errorInfo.componentStack });
  }

  componentDidUpdate(prevProps: Props) {
    if (!this.state.hasError) return;
    const prevKeys = prevProps.resetKeys;
    const nextKeys = this.props.resetKeys;
    if (!prevKeys || !nextKeys) return;
    const keysChanged =
      prevKeys.length !== nextKeys.length ||
      nextKeys.some((key, index) => !Object.is(key, prevKeys[index]));
    if (keysChanged) {
      this.resetErrorBoundary();
    }
  }

  resetErrorBoundary = () => {
    this.props.onReset?.();
    this.setState({ hasError: false, chunkRecovering: false });
  };

  handleReload = () => {
    void hardReload(undefined, { force: true });
  };

  render() {
    if (this.state.hasError) {
      if (this.state.chunkRecovering) return null;
      if (typeof this.props.fallback === 'function') {
        return this.props.fallback({ resetErrorBoundary: this.resetErrorBoundary });
      }
      // Custom fallback UI
      return (
        this.props.fallback || (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              minHeight: '100vh',
              padding: '2rem',
              background: 'linear-gradient(135deg, #1a1a2e 0%, #16213e 100%)',
              color: '#fff',
              fontFamily: 'system-ui, -apple-system, sans-serif',
            }}
          >
            <div
              style={{
                maxWidth: '500px',
                textAlign: 'center',
                background: 'rgba(255, 255, 255, 0.05)',
                padding: '3rem',
                borderRadius: '16px',
                border: '1px solid rgba(255, 255, 255, 0.1)',
              }}
            >
              <div
                style={{
                  fontSize: '4rem',
                  marginBottom: '1rem',
                }}
              >
                Warning
              </div>

              <h1
                style={{
                  fontSize: '1.5rem',
                  marginBottom: '1rem',
                  fontWeight: '600',
                }}
              >
                Something Went Wrong
              </h1>

              <p
                style={{
                  color: 'rgba(255, 255, 255, 0.7)',
                  marginBottom: '2rem',
                  lineHeight: '1.6',
                }}
              >
                Please Reload The Page. If The Problem Continues, Contact Support And Describe What
                Happened.
              </p>

              <div
                style={{
                  display: 'flex',
                  gap: '1rem',
                  justifyContent: 'center',
                  flexWrap: 'wrap',
                }}
              >
                <button
                  type="button"
                  onClick={this.resetErrorBoundary}
                  style={{
                    padding: '0.75rem 1.5rem',
                    background: 'rgba(37, 99, 235, 0.85)',
                    color: '#fff',
                    border: '1px solid rgba(96, 165, 250, 0.45)',
                    borderRadius: '8px',
                    fontSize: '1rem',
                    fontWeight: '500',
                    cursor: 'pointer',
                    transition: 'all 0.2s',
                  }}
                >
                  Try Again
                </button>
                <button
                  type="button"
                  onClick={this.handleReload}
                  style={{
                    padding: '0.75rem 1.5rem',
                    background: 'rgba(255, 255, 255, 0.1)',
                    color: '#fff',
                    border: '1px solid rgba(255, 255, 255, 0.2)',
                    borderRadius: '8px',
                    fontSize: '1rem',
                    fontWeight: '500',
                    cursor: 'pointer',
                    transition: 'all 0.2s',
                  }}
                >
                  Reload Page
                </button>
              </div>
            </div>
          </div>
        )
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;

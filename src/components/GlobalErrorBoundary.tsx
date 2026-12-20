import React from 'react';
import { AlertTriangle, RotateCw } from 'lucide-react';

interface GlobalErrorBoundaryState {
  hasError: boolean;
  message: string;
  stack?: string;
}

export class GlobalErrorBoundary extends React.Component<
  { children: React.ReactNode },
  GlobalErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): GlobalErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || 'Erreur inattendue de rendu',
      stack: error.stack,
    };
  }

  componentDidMount(): void {
    window.addEventListener('error', this.handleWindowError);
    window.addEventListener('unhandledrejection', this.handleRejection);
  }

  componentWillUnmount(): void {
    window.removeEventListener('error', this.handleWindowError);
    window.removeEventListener('unhandledrejection', this.handleRejection);
  }

  private handleWindowError = (event: ErrorEvent) => {
    const root = document.getElementById('root');
    if (root && root.children.length === 0) {
      this.setState({
        hasError: true,
        message: event.message || 'Erreur JS globale',
        stack: event.error?.stack,
      });
    }
  };

  private handleRejection = (event: PromiseRejectionEvent) => {
    const root = document.getElementById('root');
    if (root && root.children.length === 0) {
      const reason = event.reason as { message?: string; stack?: string } | string;
      this.setState({
        hasError: true,
        message: typeof reason === 'string' ? reason : reason?.message || 'Promise rejetée',
        stack: typeof reason === 'object' ? reason?.stack : undefined,
      });
    }
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-[#090d16] p-6 text-slate-100">
          <div className="w-full max-w-lg rounded-3xl border border-rose-500/30 bg-[#0e1525] p-6 shadow-2xl">
            <div className="flex items-start gap-3">
              <AlertTriangle size={24} className="mt-0.5 shrink-0 text-rose-400" />
              <div className="min-w-0 flex-1">
                <h1 className="text-base font-bold text-white">
                  Erreur d’exécution — Team Fr Compilator
                </h1>
                <p className="mt-2 text-sm text-rose-200">{this.state.message}</p>
                {this.state.stack && (
                  <pre className="mt-3 max-h-48 overflow-auto rounded-xl bg-black/50 p-3 font-mono text-[11px] text-rose-300/80">
                    {this.state.stack}
                  </pre>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-5 inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
            >
              <RotateCw size={14} />
              Recharger l’application
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

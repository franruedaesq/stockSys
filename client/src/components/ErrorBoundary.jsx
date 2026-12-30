import React from 'react';
import { AlertTriangle, Check, Copy, RefreshCw } from 'lucide-react';
import { formatSupportDetail, generateLocalRef, reportClientError } from '../lib/logger.js';

export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      componentStack: '',
      ref: '',
      copied: false
    };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, info) {
    const componentStack = info?.componentStack || '';
    const tempRef = generateLocalRef();
    this.setState({ componentStack, ref: tempRef });

    reportClientError({
      level: 'FATAL',
      source: 'client',
      message: error?.message || 'Error inesperado en interfaz',
      stack: error?.stack || '',
      componentStack
    }).then((res) => {
      if (res?.ref) {
        this.setState({ ref: res.ref });
      }
    }).catch(() => {});
  }

  handleCopy = async () => {
    const text = formatSupportDetail({
      ref: this.state.ref,
      message: this.state.error?.message || 'Error inesperado',
      stack: this.state.error?.stack || '',
      componentStack: this.state.componentStack
    });
    try {
      await navigator.clipboard.writeText(text);
      this.setState({ copied: true });
      setTimeout(() => this.setState({ copied: false }), 2500);
    } catch {
      // Fallback ignored
    }
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className={this.props.fullScreen ? 'min-h-screen bg-[#F5F2EC] flex items-center justify-center p-4' : 'py-12 flex items-center justify-center p-4'}>
        <div className="max-w-md w-full bg-white border border-[#E4DDD3] rounded-2xl p-6 shadow-sm text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-[#FEE2E2] text-[#B91C1C] flex items-center justify-center mx-auto">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <div className="space-y-1.5">
            <h1 className="font-semibold text-base text-[#1C1917]">
              Ocurrió un problema inesperado en esta pantalla
            </h1>
            <p className="text-sm text-[#57534E]">
              Tus ventas, caja y stock están guardados a salvo.
            </p>
          </div>

          {this.state.ref && (
            <div className="inline-flex items-center px-3 py-1 rounded-full bg-[#FAF8F5] border border-[#E4DDD3] text-xs font-mono font-semibold text-[#57534E]">
              {this.state.ref}
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-2 pt-1">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#D95D39] hover:bg-[#C24D2B] text-white text-xs font-semibold cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Recargar StockSys
            </button>
            <button
              type="button"
              onClick={this.handleCopy}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl border border-[#D6CFC5] bg-white hover:bg-[#FAF8F5] text-[#1C1917] text-xs font-medium cursor-pointer"
            >
              {this.state.copied ? <Check className="w-3.5 h-3.5 text-[#15803D]" /> : <Copy className="w-3.5 h-3.5" />}
              {this.state.copied ? 'Copiado' : 'Copiar detalle para soporte'}
            </button>
          </div>
        </div>
      </div>
    );
  }
}

import { Component, type ErrorInfo, type ReactNode } from "react";
import { logRuntime, errorDetails } from "$lib/runtime-log";
import { translate, normalizeLocale } from "$lib/i18n";

export default class RuntimeErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error, info: ErrorInfo) {
    logRuntime("react.failed", { ...errorDetails(error), componentStack: info.componentStack }, {}, "ERROR");
  }
  render() {
    if (!this.state.failed) return this.props.children;
    const locale = normalizeLocale(navigator.language);
    return <main role="alert" className="p-6"><p>{translate(locale, "runtime.renderFailed")}</p></main>;
  }
}

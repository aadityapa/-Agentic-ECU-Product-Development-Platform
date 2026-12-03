import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
  /** What failed, in the user's words: "The setup screen", "The app". */
  what: string;
  onClose?: () => void;
}

// Keeps a rendering error from blanking the window: shows what failed and how
// to carry on instead.
export class ErrorBoundary extends Component<Props, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`${this.props.what} failed to draw`, error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="crash" role="alert">
        <h2 className="crash__title">{this.props.what} could not be shown</h2>
        <p className="crash__text">
          This usually means the backend is still running an older version. Close the
          two server windows, run start.bat again, then reload this page.
        </p>
        <p className="crash__detail">{error.message}</p>
        <div className="crash__actions">
          {this.props.onClose && <button className="btn" onClick={this.props.onClose}>Close</button>}
          <button className="btn btn--primary" onClick={() => window.location.reload()}>Reload the page</button>
        </div>
      </div>
    );
  }
}

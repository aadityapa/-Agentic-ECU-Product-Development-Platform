import { Component, type ErrorInfo, type ReactNode } from "react";
import { isChunkLoadError } from "../../lazyWithReload";

interface Props {
  children: ReactNode;
}

// Keeps a failure of the 3D view inside the 3D panel: the rest of the screen
// (and the Board, Pin map and other tabs) keeps working.
export class Stage3DBoundary extends Component<Props, { error: Error | null; tries: number }> {
  state = { error: null as Error | null, tries: 0 };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("The 3D view failed", error, info.componentStack);
  }

  render() {
    const { error, tries } = this.state;
    if (!error) return <div key={tries} style={{ display: "contents" }}>{this.props.children}</div>;
    const stale = isChunkLoadError(error);
    return (
      <div className="stage3d__fallback" role="alert">
        {stale ? (
          <>
            <strong>A newer version of the studio is on the server.</strong>
            <span>Reload the page to open the 3D view. Your project is saved.</span>
          </>
        ) : (
          <>
            <strong>The 3D view cannot be drawn right now.</strong>
            <span>{error.message}</span>
            <span>The Board and Pin map tabs show the same hardware.</span>
          </>
        )}
        <span className="stage3d__actions">
          {!stale && (
            <button className="stage3d__btn" onClick={() => this.setState({ error: null, tries: tries + 1 })}>Try again</button>
          )}
          <button className="stage3d__btn" onClick={() => window.location.reload()}>Reload the page</button>
        </span>
      </div>
    );
  }
}

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import "./index.css";
import "./wizard.css";
import "./spatial.css";
import "./landing.css";
import "./polish.css";
import "./theme.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary what="The app">
      <App />
    </ErrorBoundary>
  </StrictMode>,
);

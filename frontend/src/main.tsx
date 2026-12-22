import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import "@fontsource-variable/anybody/wdth.css";
import App from "./App";
import { initAnalytics } from "./lib/analytics";
import "./index.css";

// Vite sets BASE_URL to the configured base ("/" unless VITE_BASE_PATH is set).
const basename = import.meta.env.BASE_URL.replace(/\/$/, "") || "/";

initAnalytics();

const root = document.getElementById("root")!;
const app = (
  <React.StrictMode>
    <BrowserRouter basename={basename}>
      <App />
    </BrowserRouter>
  </React.StrictMode>
);

// The homepage HTML is the app's own first render, so React can take it over as it is.
// Other prerendered pages are simplified versions, which the app replaces.
if ("hydrate" in root.dataset) {
  ReactDOM.hydrateRoot(root, app);
} else {
  ReactDOM.createRoot(root).render(app);
}

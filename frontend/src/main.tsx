import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import "@fontsource-variable/anybody/wdth.css";
import App from "./App";
import { initAnalytics } from "./lib/analytics";
import "./index.css";

// Vite sets BASE_URL to the configured base ("/" or "/tireswap/" on GitHub Pages).
const basename = import.meta.env.BASE_URL.replace(/\/$/, "") || "/";

initAnalytics();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <BrowserRouter basename={basename}>
      <App />
    </BrowserRouter>
  </React.StrictMode>,
);

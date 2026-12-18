import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ".", "VITE_");

  return {
    plugins: [react()],
    // GitHub Pages project sites are served from /<repo>/, so the build needs a
    // matching base. Defaults to "/" for VPS/self-hosted builds and local dev.
    base: env.VITE_BASE_PATH || "/",
  };
});

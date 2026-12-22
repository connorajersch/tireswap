import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ".", "VITE_");

  return {
    plugins: [react()],
    // Set VITE_BASE_PATH when hosting under a subpath.
    base: env.VITE_BASE_PATH || "/",
  };
});

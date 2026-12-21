/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL: string;
  readonly VITE_API_TOKEN?: string;
  readonly VITE_DATA_MODE?: "api" | "static";
  readonly VITE_BASE_PATH?: string;
  readonly VITE_UMAMI_WEBSITE_ID?: string;
  readonly VITE_ANALYTICS_DOMAIN?: string;
  readonly VITE_REMINDERS_ENDPOINT?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

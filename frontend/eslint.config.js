import js from "@eslint/js";
import tseslint from "@typescript-eslint/eslint-plugin";
import react from "eslint-plugin-react";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import prettier from "eslint-config-prettier";
import globals from "globals";

const tsFiles = ["**/*.{ts,tsx}"];

export default [
  {
    ignores: ["dist/**", "dist-prerender/**", "node_modules/**"],
  },
  js.configs.recommended,
  ...tseslint.configs["flat/recommended"].map((config) => ({
    ...config,
    files: tsFiles,
  })),
  {
    ...react.configs.flat.recommended,
    files: tsFiles,
    settings: {
      react: { version: "detect" },
    },
  },
  {
    files: tsFiles,
    plugins: { "react-hooks": reactHooks },
    rules: {
      // Keep the classic recommended pair; the plugin's newer compiler rules
      // flag intentional setState calls in effects and are enabled separately.
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
    },
  },
  {
    ...reactRefresh.configs.vite,
    files: tsFiles,
  },
  {
    files: tsFiles,
    languageOptions: {
      globals: globals.browser,
    },
    rules: {
      "react/react-in-jsx-scope": "off",
      "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
    },
  },
  {
    files: ["scripts/**/*.mjs", "*.config.{js,mjs,ts}"],
    languageOptions: {
      globals: globals.node,
    },
  },
  prettier,
];

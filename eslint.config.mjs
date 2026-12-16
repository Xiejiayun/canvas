import eslint from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      ".worktrees/**",
      "**/dist/**", "**/node_modules/**", "**/release/**", "coverage/**", "output/**",
      // These generated catalogs are checked by their provenance/regeneration tests.
      "packages/product-runtime/src/html-design-assets-data.ts",
      "packages/product-runtime/src/html-design-icons-data.ts",
      "packages/product-runtime/src/html-design-media-data.ts",
      "packages/product-runtime/src/ui-ux-pro-max-data.ts",
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["apps/mcp/view/**/*.js"],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ["apps/product/src/client/**/*.{ts,tsx}"],
    languageOptions: {
      globals: globals.browser,
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": ["warn", { "allowConstantExport": true }],
    },
  },
  {
    files: ["**/*.{mjs,cjs}", "**/*.config.{js,ts}", "apps/product/src/server/**/*.ts", "apps/product/src/test/**/*.ts"],
    languageOptions: {
      globals: globals.node,
    },
  },
);

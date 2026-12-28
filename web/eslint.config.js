import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig(
  { ignores: ["dist", "playwright-report", "test-results"] },
  tseslint.configs.strictTypeChecked,
  {
    languageOptions: { parserOptions: { projectService: { allowDefaultProject: ["*.js"] } } },
    rules: {
      eqeqeq: "error",
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-console": ["error", { allow: ["error"] }],
      "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
      // The Content-Security-Policy blocks style attributes. Use a class.
      "no-restricted-syntax": [
        "error",
        { selector: "JSXAttribute[name.name='style']", message: "Use a class: CSP blocks style." },
        {
          selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
          message: "Render elements instead.",
        },
      ],
    },
  },
);

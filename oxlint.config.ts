import { createRequire } from "node:module";

import { defineConfig } from "oxlint";
import core from "ultracite/oxlint/core";

export default defineConfig({
  extends: [core],
  ignorePatterns: [
    ...(core.ignorePatterns ?? []),
    "**/dist/**",
    "node_modules/**",
    "tools/oxlint/anti-slop/**",
  ],
  jsPlugins: [
    createRequire(
      new URL("packages/core/package.json", import.meta.url)
    ).resolve("@xstate/effect/oxlint"),
    "./scripts/oxlint-plugin-effect-tests.ts",
    { name: "anti-slop", specifier: "./tools/oxlint/anti-slop/index.ts" },
    {
      name: "anti-slop-effect",
      specifier: "./tools/oxlint/anti-slop/effect/index.ts",
    },
  ],
  options: {
    typeAware: true,
  },
  overrides: [
    {
      files: [
        "**/*.{test,spec,test-d,spec-d}.{ts,tsx,js,jsx,mts,cts,mjs,cjs}",
        "**/__tests__/**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}",
      ],
      rules: {
        "promise/prefer-await-to-then": "off",
        "typescript/no-unsafe-argument": "off",
        "typescript/no-unsafe-assignment": "off",
        "typescript/no-unsafe-call": "off",
        "typescript/no-unsafe-member-access": "off",
        "typescript/no-unsafe-type-assertion": "off",
      },
    },
  ],
  rules: {
    "anti-slop-effect/no-manual-effect-error-tag": "error",
    "anti-slop-effect/no-service-constructor-imports": "error",
    "anti-slop-effect/prefer-tagged-error-handling": "error",
    "anti-slop-effect/require-operation-span": "error",
    "anti-slop-effect/require-cause-when-narrowing": "error",
    "anti-slop/max-ternary-depth": "error",
    "anti-slop/no-chained-type-assertions": "error",
    "anti-slop/no-known-value-widening": "error",
    "anti-slop/no-module-mocking": "error",
    "anti-slop/no-reduce-accumulator-copy": "error",
    "anti-slop/no-reflect-apply": "error",
    "anti-slop/no-reflect-get": "error",
    "anti-slop/no-widen-then-assert": "error",
    "effect-tests/no-manual-effect-runtime-in-tests": "error",
    "eslint/max-classes-per-file": "off",
    "eslint/no-nested-ternary": "off",
    "eslint/no-redeclare": "off",
    "eslint/prefer-named-capture-group": "off",
    "eslint/require-unicode-regexp": "off",
    "jsdoc/require-param-description": "off",
    "typescript/consistent-return": "off",
    "typescript/switch-exhaustiveness-check": "off",
    "unicorn/no-array-method-this-argument": "off",
    "jsdoc/require-returns-description": "off",
    "oxc/no-accumulating-spread": "error",
    "promise/prefer-await-to-then": "error",
    "typescript/promise-function-async": "off",
    "unicorn/no-useless-undefined": ["error", { checkArguments: true }],
    "unicorn/throw-new-error": "off",
    "xstate-effect/no-inline-effect": "error",
  },
});

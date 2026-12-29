import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";
import { buildId } from "./build-id.ts";
import { contentSecurityPolicy } from "./csp.ts";

// The policy the site is served with, so that what it would block fails here first.
const page = readFileSync(new URL("index.html", import.meta.url), "utf8");
const policy = contentSecurityPolicy(page);

// Where `vite` and `vite preview` pass /api on to. The built site needs none of this.
const api = process.env.API_ORIGIN;
const proxy = api === undefined ? {} : { "/api": { target: api } };

// ../citations marks its imports of .json files as JSON, as Node wants it. `vite` answers them with
// a script, which the browser then refuses, so the marks are taken out for it.
const unmarkedJson: Plugin = {
  name: "unmarked-json",
  apply: "serve",
  enforce: "pre",
  transform(code, id) {
    if (!id.includes("/citations/src/")) return null;
    return { code: code.replace(/,\s*\{\s*with: \{ type: "json" \},?\s*\}/g, ""), map: null };
  },
};

export default defineConfig({
  plugins: [react(), buildId(), unmarkedJson],
  worker: { format: "es", plugins: () => [unmarkedJson] },
  build: { assetsInlineLimit: 0 }, // the policy allows no data: addresses
  server: { proxy },
  preview: { proxy, headers: { "Content-Security-Policy": policy } },
  test: {
    environment: "jsdom",
    environmentOptions: { jsdom: { url: "https://book.example.org/" } },
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["src/testing.ts"],
  },
});

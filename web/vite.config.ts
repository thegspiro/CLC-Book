import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// The policy the site is served with, so that what it would block fails here first.
const page = readFileSync(new URL("index.html", import.meta.url), "utf8");
const script = /<script>([\s\S]*?)<\/script>/.exec(page)?.[1];
if (script === undefined) throw new Error("index.html has lost its scheme script");
const hash = createHash("sha256").update(script).digest("base64");
const policy = [
  "default-src 'self'",
  `script-src 'self' 'sha256-${hash}'`,
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

// Where `vite` and `vite preview` pass /api on to. The built site needs none of this.
const api = process.env.API_ORIGIN;
const proxy = api === undefined ? {} : { "/api": { target: api } };

export default defineConfig({
  plugins: [react()],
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

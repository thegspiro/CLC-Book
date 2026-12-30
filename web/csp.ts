/** The Content-Security-Policy of the built site, used by the preview server and by nginx. */
import { createHash } from "node:crypto";

/** `page` is index.html. Its one inline script, the scheme script, is allowed by its hash. */
export function contentSecurityPolicy(page: string): string {
  const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  const script = scripts[0]?.[1];
  if (scripts.length !== 1 || script === undefined)
    throw new Error("index.html must have exactly one inline script, the scheme script");
  const hash = createHash("sha256").update(script).digest("base64");
  return [
    "default-src 'none'",
    `script-src 'self' 'sha256-${hash}'`,
    "style-src 'self'",
    "font-src 'self'",
    "img-src 'self'",
    "media-src 'self'",
    "connect-src 'self'",
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** A file for nginx that puts the policy in $content_security_policy. */
export function nginxPolicy(page: string): string {
  return `map "" $content_security_policy {\n    default "${contentSecurityPolicy(page)}";\n}\n`;
}

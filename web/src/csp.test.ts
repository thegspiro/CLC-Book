import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import { contentSecurityPolicy, nginxPolicy } from "../csp";
import page from "../index.html?raw";

test("the policy allows the scheme script exactly as index.html has it", () => {
  const script = page.split("<script>")[1]?.split("</script>")[0] ?? "";
  const hash = createHash("sha256").update(script).digest("base64");
  expect(contentSecurityPolicy(page)).toContain(`script-src 'self' 'sha256-${hash}'`);
});

test("every directive allows exactly its sources, and there is no other directive", () => {
  const directives = contentSecurityPolicy(page)
    .split("; ")
    .map((directive) => directive.split(" "))
    .map(([name, ...sources]) => [name, sources.sort()]);
  const script = page.split("<script>")[1]?.split("</script>")[0] ?? "";
  const hash = createHash("sha256").update(script).digest("base64");
  expect(directives.sort()).toEqual([
    ["base-uri", ["'none'"]],
    ["connect-src", ["'self'"]],
    ["default-src", ["'none'"]],
    ["font-src", ["'self'"]],
    ["form-action", ["'self'"]],
    ["frame-ancestors", ["'none'"]],
    ["img-src", ["'self'"]],
    ["manifest-src", ["'self'"]],
    ["media-src", ["'self'"]],
    ["script-src", ["'self'", `'sha256-${hash}'`]],
    ["style-src", ["'self'"]],
  ]);
  expect(contentSecurityPolicy(page)).toMatch(/^default-src 'none'; /);
});

test("a page without the script, or with a second one, stops the build", () => {
  expect(() => contentSecurityPolicy("<html></html>")).toThrow();
  expect(() => contentSecurityPolicy("<script>a</script><script>b</script>")).toThrow();
});

test("nginx gets the same policy", () => {
  expect(nginxPolicy(page)).toBe(
    `map "" $content_security_policy {\n    default "${contentSecurityPolicy(page)}";\n}\n`,
  );
});

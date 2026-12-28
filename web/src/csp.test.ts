import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import { contentSecurityPolicy, nginxPolicy } from "../csp";
import page from "../index.html?raw";

test("the policy allows the scheme script exactly as index.html has it", () => {
  const script = page.split("<script>")[1]?.split("</script>")[0] ?? "";
  const hash = createHash("sha256").update(script).digest("base64");
  expect(contentSecurityPolicy(page)).toContain(`script-src 'self' 'sha256-${hash}'`);
});

test("the policy starts from nothing and adds only the site itself", () => {
  const policy = contentSecurityPolicy(page);
  expect(policy).toMatch(/^default-src 'none'; /);
  for (const part of ["base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'"])
    expect(policy).toContain(part);
  expect(policy.replace(/'(self|none|sha256-[^']+)'/g, "")).not.toMatch(/['*:]/);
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

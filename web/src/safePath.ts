/** The path if it stays inside this site, or else the home page. */
export function safePath(path: unknown): string {
  if (typeof path !== "string" || !path.startsWith("/")) return "/";
  // Resolved as a browser would, which reads "//host" and "/\host" as another site.
  const base = "http://here.invalid";
  return URL.canParse(path, base) && new URL(path, base).origin === base ? path : "/";
}

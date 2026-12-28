/** The only place that calls the server. */

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  /** Status 0 is no answer at all. */
  constructor(status: number, code: string) {
    super(`${status} ${code}`);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

/** A code for an answer that did not come from the server itself, but from a proxy before it. */
function codeFor(status: number): string {
  if (status === 429) return "too_many_requests";
  if (status === 413) return "too_large";
  return [502, 503, 504].includes(status) ? "unavailable" : "server_error";
}

async function read(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

async function call<T>(method: string, path: string, body?: object): Promise<T> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(body);
  }
  let response: Response;
  try {
    response = await fetch(`/api${path}`, init);
  } catch {
    throw new ApiError(0, "offline");
  }
  if (response.status === 204) return undefined as T;
  const answer = await read(response);
  if (response.ok && answer !== undefined) return answer as T;
  const named = typeof answer === "object" && answer !== null && "error" in answer;
  const code = named && typeof answer.error === "string" ? answer.error : codeFor(response.status);
  throw new ApiError(response.status, code);
}

// The requests still on their way. A signed-in answer renews the session cookie.
const running = new Set<Promise<unknown>>();

// How long signing out waits for them. Leaving matters more than an answer that never comes.
const SIGN_OUT_WAIT_MS = 4000;

/**
 * Signing out is sent only when every other answer is in, or has had time to be, so that none
 * of them puts the dead cookie back afterwards.
 */
async function send<T>(method: string, path: string, body?: object): Promise<T> {
  if (path === "/auth/sign-out" && running.size > 0)
    await Promise.race([
      Promise.allSettled(running),
      new Promise((resolve) => setTimeout(resolve, SIGN_OUT_WAIT_MS)),
    ]);
  const request = call<T>(method, path, body);
  running.add(request);
  try {
    return await request;
  } finally {
    running.delete(request);
  }
}

export const api = {
  get: <T>(path: string) => send<T>("GET", path),
  post: <T>(path: string, body?: object) => send<T>("POST", path, body),
  put: <T>(path: string, body: object) => send<T>("PUT", path, body),
  patch: <T>(path: string, body: object) => send<T>("PATCH", path, body),
  delete: <T = undefined>(path: string) => send<T>("DELETE", path),
};

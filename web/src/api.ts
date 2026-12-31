/** The only place that calls the server. */

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** The piece that it is about, if the server names one. */
  readonly piece: number | null;
  /** The photo that it is about, if the server names one. */
  readonly photo: number | null;

  /** Status 0 is no answer at all. */
  constructor(
    status: number,
    code: string,
    piece: number | null = null,
    photo: number | null = null,
  ) {
    super(`${status} ${code}`);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.piece = piece;
    this.photo = photo;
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

interface Options {
  /** Gives up when it is aborted, as if there had been no connection. */
  signal?: AbortSignal | undefined;
  /** Goes on when the page is closed, if it is small enough. A long chapter is not. */
  outlives?: boolean;
  /** The user_key of whoever does this, for the server to refuse it if someone else is signed in. */
  as?: string | undefined;
}

/** The browser sends the cookie of whoever signed in last, in any window. */
const USER_KEY = "X-User-Key";

/** Browsers allow 64 KB for all such requests together. */
const OUTLIVES_BYTES = 60_000;

async function call<T>(
  method: string,
  path: string,
  body: object | Uint8Array<ArrayBuffer> | undefined,
  { signal, outlives = false, as }: Options,
): Promise<T> {
  const init: RequestInit = { method };
  if (signal !== undefined) init.signal = signal;
  const headers: Record<string, string> = as === undefined ? {} : { [USER_KEY]: as };
  if (body instanceof Uint8Array) {
    headers["Content-Type"] = "application/octet-stream";
    init.body = body;
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    const sent = JSON.stringify(body);
    init.body = sent;
    if (outlives && sent.length < OUTLIVES_BYTES && new Blob([sent]).size < OUTLIVES_BYTES)
      init.keepalive = true;
  }
  if (Object.keys(headers).length > 0) init.headers = headers;
  let response: Response;
  try {
    response = await fetch(`/api${path}`, init);
  } catch {
    throw new ApiError(0, "offline");
  }
  if (response.status === 204) return undefined as T;
  const answer = await read(response);
  if (response.ok && answer !== undefined) return answer as T;
  throw refusal(response, answer);
}

function refusal({ status }: Response, answer: unknown): ApiError {
  const named = typeof answer === "object" && answer !== null && "error" in answer;
  return new ApiError(
    status,
    named && typeof answer.error === "string" ? answer.error : codeFor(status),
    named && "piece_id" in answer && typeof answer.piece_id === "number" ? answer.piece_id : null,
    named && "photo_id" in answer && typeof answer.photo_id === "number" ? answer.photo_id : null,
  );
}

/**
 * Whether the browser could load this file by itself, which for a picture or a download does not
 * tell why it failed. Fails as every request does. No more than the first byte is asked for.
 */
async function find(path: string, signal: AbortSignal): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, { signal, headers: { Range: "bytes=0-0" } });
  } catch {
    throw new ApiError(0, "offline");
  }
  if (!response.ok) throw refusal(response, await read(response));
  await response.body?.cancel().catch(() => undefined);
}

/** The name that the server gives a file, in either of the two ways it writes one. */
function nameIn(disposition: string): string {
  const coded = /filename\*=utf-8''([^;]+)/i.exec(disposition)?.[1];
  if (coded !== undefined) return decodeURIComponent(coded);
  return /filename="([^"]+)"/.exec(disposition)?.[1] ?? "CLC Book.pdf";
}

/** A whole file, for where the browser cannot download it by itself. Fails as every request does. */
async function file(path: string, signal: AbortSignal): Promise<File> {
  let response: Response;
  let blob: Blob;
  try {
    response = await fetch(`/api${path}`, { signal });
    if (!response.ok) throw refusal(response, await read(response));
    blob = await response.blob();
  } catch (error) {
    throw error instanceof ApiError ? error : new ApiError(0, "offline");
  }
  const name = nameIn(response.headers.get("Content-Disposition") ?? "");
  return new File([blob], name, { type: blob.type });
}

// The requests still on their way. An answer renews the cookie of a session, or of a guest.
const running = new Set<Promise<unknown>>();

// How long signing out waits for them. Leaving matters more than an answer that never comes.
const SIGN_OUT_WAIT_MS = 4000;

async function track<T>(request: Promise<T>): Promise<T> {
  running.add(request);
  try {
    return await request;
  } finally {
    running.delete(request);
  }
}

/**
 * Signing out, or leaving as a guest, is sent only when every other answer is in, or has had time to be, so that none
 * of them puts the dead cookie back afterwards.
 */
async function send<T>(
  method: string,
  path: string,
  body?: object | Uint8Array<ArrayBuffer>,
  options: Options = {},
): Promise<T> {
  if ((path === "/auth/sign-out" || path === "/read/leave") && running.size > 0)
    await Promise.race([
      Promise.allSettled(running),
      new Promise((resolve) => setTimeout(resolve, SIGN_OUT_WAIT_MS)),
    ]);
  return track(call<T>(method, path, body, options));
}

const get = <T>(path: string, options?: Pick<Options, "signal">) =>
  send<T>("GET", path, undefined, options);

/** For reading, and for signing in and out, as a guest too. Whatever else changes something needs apiFor. */
export const api = {
  get,
  find: (path: string, signal: AbortSignal) => track(find(path, signal)),
  file: (path: string, signal: AbortSignal) => track(file(path, signal)),
  post: <T>(path: `/auth/${string}` | `/setup/${string}` | `/read/${string}`, body?: object) =>
    send<T>("POST", path, body),
};

/**
 * For the one person whose page this is. If someone else has signed in since, in another window,
 * the server does nothing and answers `other_person`.
 */
export const apiFor = (as: string) => ({
  get,
  post: <T>(path: string, body?: object, options?: Options) =>
    send<T>("POST", path, body, { ...options, as }),
  put: <T>(path: string, body: object, options?: Options) =>
    send<T>("PUT", path, body, { ...options, as }),
  /** A piece of a file, as it is. */
  putBytes: <T>(path: string, bytes: Uint8Array<ArrayBuffer>, options?: Options) =>
    send<T>("PUT", path, bytes, { ...options, as }),
  patch: <T>(path: string, body: object) => send<T>("PATCH", path, body, { as }),
  delete: <T = undefined>(path: string) => send<T>("DELETE", path, undefined, { as }),
});
export type Api = ReturnType<typeof apiFor>;

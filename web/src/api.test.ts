import { expect, test, vi } from "vitest";
import { api, apiFor, ApiError } from "./api";

const own = apiFor("a");
const answer = (body: BodyInit | null, init: ResponseInit) => {
  const fetch = vi.fn(() => Promise.resolve(new Response(body, init)));
  vi.stubGlobal("fetch", fetch);
  return fetch;
};
const failure = async (work: Promise<unknown>) => {
  const error = await work.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ApiError);
  const { status, code } = error as ApiError;
  return { status, code };
};

test("sends JSON under /api and returns the answer", async () => {
  const fetch = answer('{"code":"X"}', { status: 200 });
  expect(await own.post("/recovery-code/confirm", { code: "X" })).toEqual({ code: "X" });
  expect(fetch).toHaveBeenCalledWith("/api/recovery-code/confirm", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-User-Key": "a" },
    body: '{"code":"X"}',
  });
});

test("an answer with nothing in it is fine", async () => {
  answer(null, { status: 204 });
  await expect(own.delete("/passkeys/3")).resolves.toBeUndefined();
});

test("a refusal carries the server's code", async () => {
  answer('{"error":"last_passkey"}', { status: 409 });
  expect(await failure(own.delete("/passkeys/3"))).toEqual({ status: 409, code: "last_passkey" });
});

test.each([
  [502, "unavailable"],
  [504, "unavailable"],
  [429, "too_many_requests"],
  [413, "too_large"],
  [500, "server_error"],
  [418, "server_error"],
])("a page from something in between with status %i is %s", async (status, code) => {
  answer("<html>Bad gateway</html>", { status });
  expect(await failure(api.get("/me"))).toEqual({ status, code });
});

test("the web server's rate limit keeps its own code", async () => {
  answer('{"error":"slow_down"}', { status: 429 });
  expect(await failure(api.post("/auth/options"))).toEqual({ status: 429, code: "slow_down" });
});

test("no connection is offline", async () => {
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  expect(await failure(api.get("/me"))).toEqual({ status: 0, code: "offline" });
});

test("a good status with an unreadable body is a failure", async () => {
  answer("<html>", { status: 200 });
  expect(await failure(api.get("/me"))).toEqual({ status: 200, code: "server_error" });
});

test("signing out waits for the answers still coming, whose cookie would outlive it", async () => {
  const sent: string[] = [];
  let finish: () => void = () => undefined;
  let fail: () => void = () => undefined;
  vi.stubGlobal("fetch", (url: string) => {
    sent.push(url);
    if (url === "/api/me")
      return new Promise((resolve) => {
        finish = () => {
          resolve(new Response("{}"));
        };
      });
    if (url === "/api/passkeys")
      return new Promise((_, reject) => {
        fail = () => {
          reject(new TypeError("gone"));
        };
      });
    return Promise.resolve(new Response(null, { status: 204 }));
  });
  const me = api.get("/me");
  const list = api.get("/passkeys").catch(() => "failed");
  const out = api.post("/auth/sign-out");
  const turn = () => new Promise((resolve) => setTimeout(resolve));
  await turn();
  expect(sent).toEqual(["/api/me", "/api/passkeys"]);
  finish();
  await turn();
  expect(sent).toHaveLength(2);
  fail(); // a request that fails holds nothing up
  await out;
  await Promise.all([me, list]);
  expect(sent[2]).toBe("/api/auth/sign-out");
});

test("leaving as a guest waits too, so that no answer lets the guest in again", async () => {
  const sent: string[] = [];
  let finish: () => void = () => undefined;
  vi.stubGlobal("fetch", (url: string) => {
    sent.push(url);
    if (url !== "/api/read") return Promise.resolve(new Response(null, { status: 204 }));
    return new Promise((resolve) => {
      finish = () => {
        resolve(new Response("{}"));
      };
    });
  });
  const list = api.get("/read");
  const out = api.post("/read/leave");
  await new Promise((resolve) => setTimeout(resolve));
  expect(sent).toEqual(["/api/read"]);
  finish();
  await Promise.all([list, out]);
  expect(sent).toEqual(["/api/read", "/api/read/leave"]);
});

test("signing out does not wait for ever for an answer that never comes", async () => {
  vi.useFakeTimers();
  try {
    const sent: string[] = [];
    vi.stubGlobal("fetch", (url: string) => {
      sent.push(url);
      if (url === "/api/me") return new Promise(() => undefined);
      return Promise.resolve(new Response(null, { status: 204 }));
    });
    void api.get("/me");
    const out = api.post("/auth/sign-out");
    await vi.advanceTimersByTimeAsync(2000);
    expect(sent).toEqual(["/api/me"]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(sent).toEqual(["/api/me", "/api/auth/sign-out"]);
    await out;
  } finally {
    vi.useRealTimers();
  }
});

test("only a small request goes on when the page is closed", async () => {
  const asked: (RequestInit | undefined)[] = [];
  vi.stubGlobal("fetch", (_: string, init?: RequestInit) => {
    asked.push(init);
    return Promise.resolve(new Response("{}"));
  });
  await own.put("/x", { text: "a" }, { outlives: true });
  await own.put("/x", { text: "é".repeat(40_000) }, { outlives: true });
  await own.put("/x", { text: "a" });
  expect(asked.map((init) => init?.keepalive ?? false)).toEqual([true, false, false]);
});

test("whatever changes something says for whom, and reading and signing in do not", async () => {
  const fetch = answer("{}", { status: 200 });
  const names = () =>
    (fetch.mock.calls as unknown as [string, RequestInit][]).map(
      ([, { method, headers }]) => `${method} ${new Headers(headers).get("X-User-Key")}`,
    );
  await own.post("/x");
  await own.put("/x", {});
  await own.patch("/x", {});
  await own.delete("/x");
  await own.get("/x");
  await api.get("/x");
  await api.post("/auth/options");
  const changing = ["POST a", "PUT a", "PATCH a", "DELETE a"];
  expect(names()).toEqual([...changing, "GET null", "GET null", "POST null"]);
});

test("a file is only looked for, and why it is not there is told", async () => {
  const { signal } = new AbortController();
  const fetch = answer("%", { status: 206 });
  await expect(api.find("/exports/1/file", signal)).resolves.toBeUndefined();
  const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  expect(new Headers(init.headers).get("Range")).toBe("bytes=0-0");
  answer('{"error":"file_gone"}', { status: 404 });
  await expect(api.find("/exports/1/file", signal)).rejects.toMatchObject({ code: "file_gone" });
});

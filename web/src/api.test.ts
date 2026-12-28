import { expect, test, vi } from "vitest";
import { api, ApiError } from "./api";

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
  expect(await api.post("/recovery-code/confirm", { code: "X" })).toEqual({ code: "X" });
  expect(fetch).toHaveBeenCalledWith("/api/recovery-code/confirm", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: '{"code":"X"}',
  });
});

test("an answer with nothing in it is fine", async () => {
  answer(null, { status: 204 });
  await expect(api.delete("/passkeys/3")).resolves.toBeUndefined();
});

test("a refusal carries the server's code", async () => {
  answer('{"error":"last_passkey"}', { status: 409 });
  expect(await failure(api.delete("/passkeys/3"))).toEqual({ status: 409, code: "last_passkey" });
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

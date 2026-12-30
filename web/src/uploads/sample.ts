/** For the tests: keeps the pieces as the server does, and can fail. */

import { ApiError } from "../api";
import type { UploadServer } from "./server";

export const offline = new ApiError(0, "offline");
export const signedOut = new ApiError(401, "not_signed_in");

interface One {
  id: number;
  name: string;
  bytes: number;
  kept: Uint8Array;
  isGivenUp: boolean;
}

/** `fail` is asked before each request. With "lost" it is done, and only the answer is lost. */
export function serve(fail: (call: string) => Error | "lost" | null = () => null) {
  const all: One[] = [];
  const keys = new Map<string, One>();
  const calls: string[] = [];
  const answer = (one: One) => ({
    id: one.id,
    received: one.kept.length,
    done: one.kept.length === one.bytes,
  });
  const find = (id: number) => {
    const one = all.find((each) => each.id === id);
    if (one === undefined || one.isGivenUp) throw new ApiError(404, "not_found");
    return one;
  };
  const ask = async <T>(call: string, stop: AbortSignal | null, act: () => T): Promise<T> => {
    calls.push(call);
    const failure = fail(call);
    await Promise.resolve();
    if (stop?.aborted) throw offline;
    if (failure !== null && failure !== "lost") throw failure;
    const done = act();
    if (failure === "lost") throw offline;
    return done;
  };
  const server: UploadServer = {
    begin: (_, name, bytes, key, stop) =>
      ask(`begin ${name}`, stop, () => {
        let one = keys.get(key);
        if (one === undefined) {
          one = { id: all.length + 1, name, bytes, kept: new Uint8Array(), isGivenUp: false };
          all.push(one);
          keys.set(key, one);
        }
        one.isGivenUp = false;
        return answer(one);
      }),
    where: (id, stop) => ask(`where ${id}`, stop, () => answer(find(id)).received),
    put: (id, at, bytes, stop) =>
      ask(`put ${id} ${at}`, stop, () => {
        const one = find(id);
        if (at > one.kept.length) throw new ApiError(409, "wrong_place");
        const kept = new Uint8Array(Math.max(one.kept.length, at + bytes.length));
        kept.set(one.kept);
        kept.set(bytes, at);
        one.kept = kept;
        return answer(one);
      }),
    giveUp: (id) =>
      ask(`give up ${id}`, null, () => {
        const one = find(id);
        one.isGivenUp = true;
        one.kept = new Uint8Array();
        return undefined;
      }),
  };
  return { server, all, calls };
}

export const file = (name: string, size = 10) =>
  new File([Uint8Array.from({ length: size }, (_, index) => index % 251)], name);

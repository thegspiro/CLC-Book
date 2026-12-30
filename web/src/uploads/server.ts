import { api, apiFor } from "../api";
import type { Taken } from "./pieces";

/** No piece of a file takes longer, unless the connection hangs. */
const PIECE_MS = 120_000;
/** The same for a request with a few words in it. */
const SHORT_MS = 30_000;
/** The server cuts it there. The name is only shown. */
const NAME_LENGTH = 255;

/** Gives up when it is told to stop, or after so long. */
export async function within<T>(
  ms: number,
  stop: AbortSignal,
  ask: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const either = new AbortController();
  const abort = () => {
    either.abort();
  };
  const timer = setTimeout(abort, ms);
  stop.addEventListener("abort", abort);
  if (stop.aborted) abort(); // it is not told again
  try {
    return await ask(either.signal);
  } finally {
    clearTimeout(timer);
    stop.removeEventListener("abort", abort);
  }
}

export const forPiece = <T>(stop: AbortSignal, ask: (signal: AbortSignal) => Promise<T>) =>
  within(PIECE_MS, stop, ask);

export interface Begun extends Taken {
  id: number;
}

export const uploadServer = (user: string) => {
  const own = apiFor(user);
  return {
    /** With the same key it gives the same upload. */
    begin: (purpose: string, name: string, bytes: number, key: string, stop: AbortSignal) =>
      within(SHORT_MS, stop, (signal) =>
        own.post<Begun>(
          "/uploads",
          { purpose, file_name: name.slice(0, NAME_LENGTH), bytes, key },
          { signal },
        ),
      ),
    /** How much of it is there. */
    where: async (id: number, stop: AbortSignal) =>
      (await within(SHORT_MS, stop, (signal) => api.get<Begun>(`/uploads/${id}`, { signal })))
        .received,
    put: (id: number, at: number, bytes: Uint8Array<ArrayBuffer>, stop: AbortSignal) =>
      forPiece(stop, (signal) =>
        own.putBytes<Begun>(`/uploads/${id}/file?at=${at}`, bytes, { signal }),
      ),
    giveUp: (id: number) => own.delete(`/uploads/${id}`),
  };
};
export type UploadServer = ReturnType<typeof uploadServer>;

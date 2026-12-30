import { api, apiFor } from "../api";
import type { IndexMarks, WordFile } from "./indexMarks";
import type { Answer, BroughtIn, Found, Import, Stayed } from "./types";

/** No piece of the file takes longer, unless the connection hangs. */
const PIECE_MS = 120_000;
/** The same for a few answers. */
const ANSWER_MS = 30_000;

export const importServer = (user: string) => {
  const own = apiFor(user);
  return {
    current: async () => (await api.get<{ import: Import | null }>("/imports/current")).import,
    begin: (file_name: string, bytes: number) => own.post<Import>("/imports", { file_name, bytes }),
    /** `before` is the sha256 of all that stands before the piece, for the server to compare. */
    put: async (
      id: number,
      at: number,
      bytes: Uint8Array<ArrayBuffer>,
      stop: AbortSignal,
      before?: string,
    ) => {
      const either = new AbortController();
      const abort = () => {
        either.abort();
      };
      const timer = setTimeout(abort, PIECE_MS);
      stop.addEventListener("abort", abort);
      const { signal } = either;
      const sum = before === undefined ? "" : `&before=${before}`;
      const path = `/imports/${id}/file?at=${at}${sum}`;
      try {
        return (await own.putBytes<{ received: number }>(path, bytes, { signal })).received;
      } finally {
        clearTimeout(timer);
        stop.removeEventListener("abort", abort);
      }
    },
    discard: (id: number) => own.post<undefined>(`/imports/${id}/discard`),
    found: (id: number) => api.get<Found>(`/imports/${id}/found`),
    /** All that there are then. */
    answer: async (id: number, answers: readonly Answer[]) => {
      const signal = AbortSignal.timeout(ANSWER_MS);
      const path = `/imports/${id}/answers`;
      return (await own.put<{ answers: Answer[] }>(path, { answers }, { signal })).answers;
    },
    bringIn: async (id: number) =>
      (await own.post<{ pieces: BroughtIn[] }>(`/imports/${id}/bring-in`)).pieces,
    takeOut: async (id: number) =>
      (await own.post<{ stayed: Stayed[] }>(`/imports/${id}/take-out`)).stayed,
    /** The files that have something in the book, the newest first. */
    inTheBook: async () => (await own.get<{ imports: WordFile[] }>("/imports/in-the-book")).imports,
    /** The pieces in which there are suggested changes. */
    suggested: async () => {
      const { pieces } = await own.get<{ pieces: { id: number; suggestions?: number }[] }>(
        "/outline/marks",
      );
      return new Set(pieces.filter(({ suggestions = 0 }) => suggestions > 0).map(({ id }) => id));
    },
    indexMarks: (id: number) => own.get<IndexMarks>(`/imports/${id}/index-marks`),
  };
};
export type ImportServer = ReturnType<typeof importServer>;

export const pictureAddress = (id: number, n: number) => `/api/imports/${id}/pictures/${n}`;
